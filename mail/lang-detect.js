/**
 * Lightweight email language detection for the mail banner.
 *
 * Mail pages declare the UI language, not the language of the opened message,
 * so the page-level "declared language" check cannot decide whether a banner
 * is warranted. This module classifies the message text itself, cheaply and
 * offline:
 *
 *   1. Script ranges decide most non-Latin languages outright (CJK, kana,
 *      Hangul, Cyrillic, Arabic, Hebrew, Greek, Devanagari, Thai).
 *   2. For Latin-script text, common stopwords vote for en/de/es/fr/it/pt/nl.
 *
 * The result is a hint, not a proof: `needsBanner` only fires when the
 * detected language is confidently different from the target, so a wrong
 * guess costs nothing and a missed guess simply leaves the banner hidden
 * (Alt+A page translation remains available as the fallback).
 */
(function (root) {
    'use strict';
    if (root.LctMailLangDetect) return;

    const STOPWORDS = {
        en: ['the', 'and', 'is', 'are', 'you', 'your', 'for', 'with', 'this', 'that',
            'please', 'we', 'our', 'will', 'from', 'have', 'has', 'been', 'when', 'all'],
        de: ['der', 'die', 'das', 'und', 'ist', 'sind', 'sie', 'wir', 'mit', 'für',
            'von', 'nicht', 'eine', 'einen', 'sehr', 'auch', 'wenn', 'bitte', 'danke', 'ihr'],
        es: ['el', 'la', 'los', 'las', 'y', 'es', 'son', 'usted', 'nosotros', 'con',
            'para', 'gracias', 'favor', 'también', 'cuando', 'este', 'esta', 'han', 'hay', 'por'],
        fr: ['le', 'la', 'les', 'et', 'est', 'sont', 'vous', 'nous', 'avec', 'pour',
            'merci', 'aussi', 'quand', 'cette', 'ces', 'ont', 'aux', 'des', 'dans', 'sur'],
        pt: ['o', 'a', 'os', 'as', 'e', 'é', 'são', 'você', 'nós', 'com',
            'para', 'obrigado', 'obrigada', 'também', 'quando', 'este', 'esta', 'têm', 'há', 'por'],
        it: ['il', 'lo', 'la', 'i', 'gli', 'le', 'e', 'è', 'sono', 'voi',
            'noi', 'con', 'per', 'grazie', 'anche', 'quando', 'questo', 'questa', 'hanno', 'da'],
        nl: ['de', 'het', 'een', 'en', 'is', 'zijn', 'u', 'wij', 'met', 'voor',
            'dank', 'ook', 'wanneer', 'deze', 'dit', 'hebben', 'van', 'niet', 'aan', 'op']
    };

    const SCRIPT_RANGES = [
        [/[\u3040-\u309F]/u, 'ja'],           // Hiragana (Japanese-only kana)
        [/[\u30A0-\u30FF\u31F0-\u31FF]/u, 'ja'], // Katakana
        [/[\uAC00-\uD7AF\u1100-\u11FF]/u, 'ko'], // Hangul
        [/[\u0400-\u04FF]/u, 'ru'],           // Cyrillic
        [/[\u0600-\u06FF\u0750-\u077F]/u, 'ar'], // Arabic
        [/[\u0590-\u05FF]/u, 'he'],           // Hebrew
        [/[\u0370-\u03FF]/u, 'el'],           // Greek
        [/[\u0900-\u097F]/u, 'hi'],           // Devanagari
        [/[\u0E00-\u0E7F]/u, 'th']            // Thai
    ];

    function countMatches(text, regex) {
        const matches = text.match(new RegExp(regex.source, 'gu'));
        return matches ? matches.length : 0;
    }

    /**
     * Detect the likely language of `text`.
     * Returns { language, confidence } where confidence is 0..1, or
     * { language: null, confidence: 0 } when there is nothing to go on.
     */
    function detectLanguage(text) {
        const sample = String(text || '').slice(0, 4000);
        if (!sample.trim()) return { language: null, confidence: 0 };

        let latin = 0;
        let han = 0;
        const scriptCounts = [];
        for (const [regex, lang] of SCRIPT_RANGES) {
            const count = countMatches(sample, regex);
            if (count) scriptCounts.push({ lang, count });
        }
        latin = countMatches(sample, /[A-Za-zÀ-ÿ]/u);
        han = countMatches(sample, /[\u4E00-\u9FFF]/u);

        const bestScript = scriptCounts.sort((a, b) => b.count - a.count)[0] || null;
        const scriptTotal = scriptCounts.reduce((sum, s) => sum + s.count, 0)
            + han + latin;

        // A script that dominates is dialect-proof: kana/Hangul/Cyrillic/etc.
        // cannot be mistaken for one another the way Latin languages can.
        if (bestScript && bestScript.count >= 5 && scriptTotal > 0
            && bestScript.count / scriptTotal >= 0.30) {
            return {
                language: bestScript.lang,
                confidence: Math.min(1, bestScript.count / scriptTotal + 0.4)
            };
        }

        // Han without kana is most often Chinese; a Japanese mail leads with
        // kana long before it reaches this branch. Latin share keeps mixed
        // en/zh mails (mostly Latin) from being called Chinese.
        if (han >= 5 && han / Math.max(1, han + latin) >= 0.30) {
            return { language: 'zh', confidence: Math.min(0.95, han / Math.max(1, han + latin) + 0.3) };
        }

        if (latin < 5) return { language: null, confidence: 0 };

        // Latin script: stopword vote. Short texts and stopword-free texts stay
        // unknown rather than guessing — the banner simply does not appear.
        const words = sample.toLowerCase().match(/[\p{L}']+/gu) || [];
        if (words.length < 8) return { language: null, confidence: 0 };

        const scores = {};
        for (const word of words) {
            for (const lang of Object.keys(STOPWORDS)) {
                if (STOPWORDS[lang].includes(word)) {
                    scores[lang] = (scores[lang] || 0) + 1;
                }
            }
        }
        const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
        if (!ranked.length || ranked[0][1] < 3) return { language: null, confidence: 0 };

        const [winner, winnerScore] = ranked[0];
        const runnerUp = ranked[1] ? ranked[1][1] : 0;
        const confidence = Math.min(1, 0.45 + (winnerScore - runnerUp) / Math.max(1, winnerScore) * 0.4
            + Math.min(0.15, winnerScore / words.length));
        return { language: winner, confidence };
    }

    function normalizeCode(code) {
        if (!code) return '';
        return String(code).split('-')[0].split('_')[0].toLowerCase();
    }

    /**
     * True only when the text is confidently in a language other than the
     * target. Unknown stays false on purpose: no banner, no surprise rewrite.
     */
    function needsBanner(text, targetLanguage) {
        const target = normalizeCode(targetLanguage);
        if (!target) return false;
        const detected = detectLanguage(text);
        if (!detected.language || detected.confidence < 0.55) return false;
        return detected.language !== target;
    }

    root.LctMailLangDetect = { detectLanguage, needsBanner };
})(typeof window !== 'undefined' ? window : globalThis);
