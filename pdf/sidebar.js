/**
 * PDF viewer sidebar: outline (table of contents) tree + lazy page thumbnails.
 *
 * Exposed as `window.LctPdfSidebar` (`createSidebar(options)`).
 * Depends on `window.LctPdfNavigation` loaded beforehand.
 */
(function (scope) {
    'use strict';

    const SIDEBAR_OPEN_KEY = 'pdfSidebarOpen';
    const THUMB_MAX_WIDTH = 140;

    function createSidebar(options) {
        const opts = options || {};
        const els = opts.els || {};
        const Nav = scope.LctPdfNavigation;
        const storage = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
        const onSelectPage = typeof opts.onSelectPage === 'function' ? opts.onSelectPage : () => {};
        const onToggle = typeof opts.onToggle === 'function' ? opts.onToggle : () => {};
        const renderThumbnail = typeof opts.renderThumbnail === 'function' ? opts.renderThumbnail : null;

        let docGen = 0;
        let isOpen = false;
        let activeTab = 'outline';
        let activePage = 1;
        let flatOutline = [];
        let outlineButtons = [];
        let thumbEntries = [];      // { pageObj, button, canvas, rendered, queued }
        let thumbByPage = new Map();
        let thumbObserver = null;
        let thumbQueue = [];
        let thumbDraining = false;

        function readStoredOpen() {
            if (!storage) return false;
            try { return storage.getItem(SIDEBAR_OPEN_KEY) === '1'; } catch (_) { return false; }
        }

        function writeStoredOpen(val) {
            if (!storage) return;
            try { storage.setItem(SIDEBAR_OPEN_KEY, val ? '1' : '0'); } catch (_) {}
        }

        function disconnectThumbObserver() {
            if (thumbObserver) {
                thumbObserver.disconnect();
                thumbObserver = null;
            }
        }

        function setTab(tab) {
            activeTab = tab === 'thumbnails' ? 'thumbnails' : 'outline';
            const isOutline = activeTab === 'outline';
            if (els.tabOutline) {
                els.tabOutline.classList.toggle('active', isOutline);
                els.tabOutline.setAttribute('aria-selected', String(isOutline));
            }
            if (els.tabThumbs) {
                els.tabThumbs.classList.toggle('active', !isOutline);
                els.tabThumbs.setAttribute('aria-selected', String(!isOutline));
            }
            if (els.outlinePanel) els.outlinePanel.hidden = !isOutline;
            if (els.thumbPanel) els.thumbPanel.hidden = isOutline;

            if (!isOutline && isOpen) {
                queueVisibleThumbnails();
                scrollActiveThumbIntoView();
            }
        }

        function setOpen(open, { persist = true, silent = false } = {}) {
            isOpen = !!open;
            if (els.sidebar) els.sidebar.hidden = !isOpen;
            if (els.toggleBtn) {
                els.toggleBtn.setAttribute('aria-expanded', String(isOpen));
                els.toggleBtn.classList.toggle('active', isOpen);
            }
            if (persist) writeStoredOpen(isOpen);
            if (isOpen && activeTab === 'thumbnails') {
                queueVisibleThumbnails();
                scrollActiveThumbIntoView();
            }
            if (!silent) onToggle(isOpen);
        }

        function buildOutlineNode(node) {
            const li = document.createElement('li');
            li.className = 'pdf-outline-node';

            const row = document.createElement('div');
            row.className = 'pdf-outline-row';
            row.style.paddingLeft = (6 + (node.depth || 0) * 14) + 'px';

            const hasChildren = Array.isArray(node.items) && node.items.length > 0;
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'pdf-outline-toggle';
            if (hasChildren) {
                toggle.textContent = '▾';
                toggle.title = '折りたたむ';
                toggle.setAttribute('aria-expanded', 'true');
                toggle.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const collapsed = li.classList.toggle('collapsed');
                    toggle.textContent = collapsed ? '▸' : '▾';
                    toggle.setAttribute('aria-expanded', String(!collapsed));
                });
            } else {
                toggle.classList.add('spacer');
                toggle.disabled = true;
                toggle.setAttribute('aria-hidden', 'true');
            }

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'pdf-outline-item';

            const label = document.createElement('span');
            label.className = 'pdf-outline-title';
            label.textContent = node.title || '(無題)';
            btn.appendChild(label);

            if (typeof node.pageNumber === 'number') {
                const pageBadge = document.createElement('span');
                pageBadge.className = 'pdf-outline-page';
                pageBadge.textContent = String(node.pageNumber);
                btn.appendChild(pageBadge);
                btn.addEventListener('click', () => onSelectPage(node.pageNumber));
            } else if (node.url && /^https?:/i.test(node.url)) {
                const extBadge = document.createElement('span');
                extBadge.className = 'pdf-outline-page';
                extBadge.textContent = '↗';
                btn.appendChild(extBadge);
                btn.addEventListener('click', () => {
                    window.open(node.url, '_blank', 'noopener,noreferrer');
                });
            } else {
                btn.disabled = true;
            }

            outlineButtons.push(btn);
            row.append(toggle, btn);
            li.appendChild(row);

            if (hasChildren) {
                const sub = document.createElement('ul');
                sub.className = 'pdf-outline-list';
                for (const child of node.items) {
                    sub.appendChild(buildOutlineNode(child));
                }
                li.appendChild(sub);
            }
            return li;
        }

        function renderOutlineTree(outlineTree) {
            if (!els.outlinePanel) return;
            els.outlinePanel.innerHTML = '';
            outlineButtons = [];
            flatOutline = Nav ? Nav.flattenOutline(outlineTree) : [];

            if (!Array.isArray(outlineTree) || !outlineTree.length) {
                const empty = document.createElement('div');
                empty.className = 'pdf-outline-empty';
                const msg = document.createElement('p');
                msg.textContent = 'この PDF には目次がありません';
                const switchBtn = document.createElement('button');
                switchBtn.type = 'button';
                switchBtn.className = 'pdf-outline-switch-btn';
                switchBtn.textContent = 'サムネイルを表示';
                switchBtn.addEventListener('click', () => setTab('thumbnails'));
                empty.append(msg, switchBtn);
                els.outlinePanel.appendChild(empty);
                return;
            }

            const ul = document.createElement('ul');
            ul.className = 'pdf-outline-list pdf-outline-root';
            for (const item of outlineTree) {
                ul.appendChild(buildOutlineNode(item));
            }
            els.outlinePanel.appendChild(ul);
        }

        function buildThumbnails(pages) {
            if (!els.thumbPanel) return;
            els.thumbPanel.innerHTML = '';
            thumbEntries = [];
            thumbByPage = new Map();
            thumbQueue = [];
            disconnectThumbObserver();

            if (!Array.isArray(pages) || !pages.length) return;

            const grid = document.createElement('div');
            grid.className = 'pdf-thumb-grid';

            for (const p of pages) {
                const dims = Nav
                    ? Nav.computeThumbnailSize(p.vp && p.vp.width, p.vp && p.vp.height, THUMB_MAX_WIDTH)
                    : { width: THUMB_MAX_WIDTH, height: Math.round(THUMB_MAX_WIDTH * 1.414) };

                const item = document.createElement('button');
                item.type = 'button';
                item.className = 'pdf-thumb-item';
                item.dataset.page = String(p.i);

                const frame = document.createElement('div');
                frame.className = 'pdf-thumb-frame';
                frame.style.aspectRatio = `${dims.width} / ${dims.height}`;

                const canvas = document.createElement('canvas');
                canvas.className = 'pdf-thumb-canvas';
                canvas.width = dims.width;
                canvas.height = dims.height;
                frame.appendChild(canvas);

                const label = document.createElement('span');
                label.className = 'pdf-thumb-label';
                label.textContent = String(p.i);

                item.append(frame, label);
                item.addEventListener('click', () => onSelectPage(p.i));
                grid.appendChild(item);

                const entry = {
                    pageObj: p,
                    button: item,
                    canvas,
                    width: dims.width,
                    height: dims.height,
                    rendered: false,
                    queued: false
                };
                thumbEntries.push(entry);
                thumbByPage.set(p.i, entry);
            }

            els.thumbPanel.appendChild(grid);

            if (typeof IntersectionObserver === 'function') {
                thumbObserver = new IntersectionObserver(entries => {
                    if (!isOpen || activeTab !== 'thumbnails') return;
                    for (const en of entries) {
                        if (!en.isIntersecting) continue;
                        const pageNum = Number(en.target.dataset.page);
                        const entry = thumbByPage.get(pageNum);
                        if (entry) enqueueThumbnail(entry);
                    }
                }, { root: els.thumbPanel, rootMargin: '200px' });

                for (const entry of thumbEntries) {
                    thumbObserver.observe(entry.button);
                }
            }
        }

        function queueVisibleThumbnails() {
            if (!els.thumbPanel || !thumbEntries.length) return;
            const panelRect = els.thumbPanel.getBoundingClientRect();
            const margin = 200;
            for (const entry of thumbEntries) {
                if (entry.rendered || entry.queued) continue;
                const r = entry.button.getBoundingClientRect();
                if (r.height === 0 && r.width === 0) continue;
                if (r.bottom >= panelRect.top - margin && r.top <= panelRect.bottom + margin) {
                    enqueueThumbnail(entry);
                }
            }
        }

        function enqueueThumbnail(entry) {
            if (!entry || entry.rendered || entry.queued) return;
            entry.queued = true;
            thumbQueue.push(entry);
            if (!thumbDraining) drainThumbnailQueue();
        }

        async function drainThumbnailQueue() {
            if (thumbDraining || !renderThumbnail) return;
            thumbDraining = true;
            const gen = docGen;
            try {
                while (thumbQueue.length > 0 && gen === docGen) {
                    if (!isOpen || activeTab !== 'thumbnails') {
                        while (thumbQueue.length > 0) {
                            const skipped = thumbQueue.shift();
                            if (skipped) skipped.queued = false;
                        }
                        break;
                    }
                    const entry = thumbQueue.shift();
                    if (!entry || entry.rendered) {
                        if (entry) entry.queued = false;
                        continue;
                    }
                    try {
                        await renderThumbnail(entry.pageObj, entry.canvas, entry.width, entry.height);
                        if (gen !== docGen) break;
                        entry.rendered = true;
                    } catch (_) {
                        // keep unrendered so retry is possible later
                    } finally {
                        entry.queued = false;
                    }
                }
            } finally {
                thumbDraining = false;
                if (thumbQueue.length > 0 && isOpen && activeTab === 'thumbnails') {
                    drainThumbnailQueue();
                }
            }
        }

        function syncThumbnailFromMain(pageObj) {
            if (!pageObj) return;
            const entry = thumbByPage.get(pageObj.i);
            const canRender = entry && !entry.rendered && pageObj.rendered
                && pageObj.canvas && pageObj.canvas.width;
            if (!canRender) return;
            const ctx = entry.canvas.getContext('2d');
            if (!ctx) return;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, entry.canvas.width, entry.canvas.height);
            ctx.drawImage(pageObj.canvas, 0, 0, entry.canvas.width, entry.canvas.height);
            entry.rendered = true;
        }

        function scrollActiveThumbIntoView() {
            if (!isOpen || activeTab !== 'thumbnails') return;
            const entry = thumbByPage.get(activePage);
            if (entry && entry.button && typeof entry.button.scrollIntoView === 'function') {
                entry.button.scrollIntoView({ block: 'nearest' });
            }
        }

        function setActivePage(pageNumber) {
            const page = Math.max(1, Math.floor(Number(pageNumber) || 1));
            activePage = page;

            for (const entry of thumbEntries) {
                entry.button.classList.toggle('active', entry.pageObj.i === page);
            }
            scrollActiveThumbIntoView();

            const activeIdx = Nav ? Nav.findActiveOutlineIndex(flatOutline, page) : -1;
            for (let i = 0; i < outlineButtons.length; i++) {
                outlineButtons[i].classList.toggle('active', i === activeIdx);
            }
        }

        function setDocument(pages, outlineTree) {
            docGen++;
            thumbQueue = [];
            renderOutlineTree(outlineTree);
            buildThumbnails(pages);
            const hasOutline = Array.isArray(outlineTree) && outlineTree.length > 0;
            setTab(hasOutline ? 'outline' : 'thumbnails');
            if (els.toggleBtn) els.toggleBtn.hidden = false;
            setOpen(readStoredOpen(), { persist: false, silent: true });
            setActivePage(1);
        }

        function clear() {
            docGen++;
            thumbQueue = [];
            disconnectThumbObserver();
            thumbEntries = [];
            thumbByPage = new Map();
            flatOutline = [];
            outlineButtons = [];
            if (els.outlinePanel) els.outlinePanel.innerHTML = '';
            if (els.thumbPanel) els.thumbPanel.innerHTML = '';
            if (els.sidebar) els.sidebar.hidden = true;
            if (els.toggleBtn) {
                els.toggleBtn.hidden = true;
                els.toggleBtn.setAttribute('aria-expanded', 'false');
                els.toggleBtn.classList.remove('active');
            }
            isOpen = false;
        }

        if (els.toggleBtn) {
            els.toggleBtn.addEventListener('click', () => setOpen(!isOpen, { persist: true }));
        }
        if (els.closeBtn) {
            els.closeBtn.addEventListener('click', () => setOpen(false, { persist: true }));
        }
        if (els.tabOutline) {
            els.tabOutline.addEventListener('click', () => setTab('outline'));
        }
        if (els.tabThumbs) {
            els.tabThumbs.addEventListener('click', () => setTab('thumbnails'));
        }

        return {
            setDocument,
            syncThumbnailFromMain,
            setActivePage,
            setOpen,
            setTab,
            clear,
            isOpen: () => isOpen
        };
    }

    scope.LctPdfSidebar = { createSidebar };
})(typeof window !== 'undefined' ? window : globalThis);
