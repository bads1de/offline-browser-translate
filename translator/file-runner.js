/**
 * Batched whole-file translation runner with pause, cancel, resume,
 * range filtering, per-item failure tracking, and retry-failed support.
 *
 * Classic script (no build, no ES modules); exposes `LctFileTranslateRunner`.
 */
(function (root) {
    'use strict';
    if (root.LctFileTranslateRunner) return;

    const MAX_BATCH_ITEMS = 8;
    const MAX_BATCH_CHARS = 2400;
    const MAX_CONSECUTIVE_FAILED_BATCHES = 3;

    function packBatches(segments) {
        const batches = [];
        let current = [];
        let currentChars = 0;

        for (const seg of segments) {
            const len = String(seg.text || '').length;
            if (len > MAX_BATCH_CHARS) {
                if (current.length) {
                    batches.push(current);
                    current = [];
                    currentChars = 0;
                }
                batches.push([seg]);
                continue;
            }
            if (current.length >= MAX_BATCH_ITEMS || (current.length > 0 && currentChars + len > MAX_BATCH_CHARS)) {
                batches.push(current);
                current = [];
                currentChars = 0;
            }
            current.push(seg);
            currentChars += len;
        }
        if (current.length) batches.push(current);
        return batches;
    }

    function createRunner() {
        let generation = 0;
        let currentGen = 0;
        let running = false;
        const stopModes = new Map(); // gen -> 'pause' | 'cancel'
        let activeRequestId = null;

        function nextRequestId() {
            return 'file_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
        }

        function requestStop(mode, send) {
            if (!running) return;
            stopModes.set(currentGen, mode);
            generation++;
            running = false;
            const reqId = activeRequestId;
            activeRequestId = null;
            if (reqId && send && root.LctTranslateClient && typeof root.LctTranslateClient.cancel === 'function') {
                root.LctTranslateClient.cancel(send, reqId);
            }
        }

        function pause(send) {
            requestStop('pause', send);
        }

        function cancel(send) {
            requestStop('cancel', send);
        }

        function isRunning() {
            return running;
        }

        async function run({
            segments = [],
            translations = {},
            failedIds = [],
            allowedUnits = null,
            onlyFailed = false,
            sourceLanguage = 'auto',
            targetLanguage = 'ja',
            send,
            onProgress,
            onSave
        } = {}) {
            if (running) {
                return { status: 'busy', translations: { ...translations }, failedIds: [...failedIds] };
            }

            const gen = ++generation;
            currentGen = gen;
            running = true;
            activeRequestId = null;

            const resultMap = { ...translations };
            const failedSet = new Set(Array.isArray(failedIds) ? failedIds : []);
            const scopedSegments = allowedUnits
                ? segments.filter(seg => allowedUnits.has(seg.unitIndex))
                : segments;
            const total = scopedSegments.length;

            const isDone = seg => typeof resultMap[seg.id] === 'string' && resultMap[seg.id].trim() !== '';
            const pendingSegments = scopedSegments.filter(seg => {
                if (onlyFailed) return failedSet.has(seg.id);
                return !isDone(seg);
            });

            const countDone = () => scopedSegments.reduce((acc, seg) => acc + (isDone(seg) ? 1 : 0), 0);
            const startedAt = Date.now();
            const initialDone = countDone();

            const emitProgress = (activeCount = 0) => {
                if (typeof onProgress !== 'function') return;
                const done = countDone();
                const progressed = Math.max(0, done - initialDone);
                const remaining = Math.max(0, total - done);
                const elapsedSec = Math.max(0.001, (Date.now() - startedAt) / 1000);
                const etaSeconds = (progressed > 0 && remaining > 0)
                    ? Math.round((elapsedSec / progressed) * remaining)
                    : null;
                onProgress({
                    done,
                    total,
                    failed: failedSet.size,
                    percent: total > 0 ? Math.round((done / total) * 100) : 100,
                    etaSeconds,
                    activeCount
                });
            };

            const emitSave = async () => {
                if (typeof onSave !== 'function') return;
                await onSave({
                    translations: { ...resultMap },
                    failedIds: [...failedSet],
                    doneCount: countDone(),
                    totalSegments: total
                });
            };

            const batches = packBatches(pendingSegments);
            let consecutiveFailedBatches = 0;
            let lastError = null;
            let finalStatus = 'done';

            emitProgress(0);

            try {
                for (const batch of batches) {
                    if (gen !== generation) {
                        finalStatus = stopModes.get(gen) === 'cancel' ? 'cancelled' : 'paused';
                        break;
                    }

                    const reqId = nextRequestId();
                    activeRequestId = reqId;
                    emitProgress(batch.length);

                    let resp = null;
                    let batchErr = null;
                    try {
                        resp = await root.LctTranslateClient.translate(
                            send,
                            batch.map(seg => ({ id: seg.id, text: seg.text })),
                            { targetLanguage, sourceLanguage, requestId: reqId }
                        );
                    } catch (e) {
                        batchErr = e;
                    }

                    if (gen !== generation) {
                        finalStatus = stopModes.get(gen) === 'cancel' ? 'cancelled' : 'paused';
                        break;
                    }
                    activeRequestId = null;

                    let failedInBatch = 0;
                    if (!batchErr && resp && Array.isArray(resp.translations)) {
                        const byId = new Map();
                        for (const entry of resp.translations) {
                            if (entry && entry.id !== undefined) byId.set(entry.id, entry);
                        }
                        for (const seg of batch) {
                            const entry = byId.get(seg.id);
                            if (!entry || entry.error || typeof entry.text !== 'string' || !entry.text.trim()) {
                                failedInBatch++;
                                failedSet.add(seg.id);
                                if (entry && entry.error) lastError = entry.error;
                            } else {
                                resultMap[seg.id] = entry.text;
                                failedSet.delete(seg.id);
                            }
                        }
                    } else {
                        failedInBatch = batch.length;
                        lastError = (batchErr && batchErr.message) || 'Translation failed';
                        for (const seg of batch) failedSet.add(seg.id);
                    }

                    if (failedInBatch === batch.length) {
                        consecutiveFailedBatches++;
                    } else {
                        consecutiveFailedBatches = 0;
                    }

                    emitProgress(0);
                    await emitSave();

                    if (consecutiveFailedBatches >= MAX_CONSECUTIVE_FAILED_BATCHES) {
                        finalStatus = 'paused';
                        break;
                    }
                }
            } finally {
                stopModes.delete(gen);
                if (gen === generation) {
                    running = false;
                    activeRequestId = null;
                }
            }

            if (finalStatus !== 'cancelled') {
                emitProgress(0);
            }

            return {
                status: finalStatus,
                translations: resultMap,
                failedIds: [...failedSet],
                error: lastError,
                doneCount: countDone(),
                totalSegments: total
            };
        }

        return {
            run,
            pause,
            cancel,
            isRunning
        };
    }

    root.LctFileTranslateRunner = {
        createRunner,
        packBatches,
        MAX_BATCH_ITEMS,
        MAX_BATCH_CHARS
    };
})(typeof window !== 'undefined' ? window : globalThis);
