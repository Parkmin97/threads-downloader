/**
 * ThreadsSaver - Frontend JavaScript Logic
 */

document.addEventListener('DOMContentLoaded', () => {
    // DOM Elements
    const extractForm = document.getElementById('extract-form');
    const urlInput = document.getElementById('url-input');
    const pasteBtn = document.getElementById('paste-btn');
    const clearBtn = document.getElementById('clear-btn');
    const submitBtn = document.getElementById('submit-btn');

    const loadingState = document.getElementById('loading-state');
    const loadingStatusText = document.getElementById('loading-status-text');

    const errorBanner = document.getElementById('error-banner');
    const errorTitle = document.getElementById('error-title');
    const errorMsg = document.getElementById('error-msg');
    const closeErrorBtn = document.getElementById('close-error-btn');

    const resultSection = document.getElementById('result-section');
    const authorAvatar = document.getElementById('author-avatar');
    const authorUsername = document.getElementById('author-username');
    const postCaption = document.getElementById('post-caption');
    const postLink = document.getElementById('post-link');

    const mediaGrid = document.getElementById('media-grid');
    const mediaCountBadge = document.getElementById('media-count-badge');
    const selectAllCheckbox = document.getElementById('select-all-checkbox');
    const downloadSelectedZipBtn = document.getElementById('download-selected-zip-btn');

    const previewModal = document.getElementById('preview-modal');
    const modalBody = document.getElementById('modal-body');
    const modalTitle = document.getElementById('modal-title');
    const modalDownloadBtn = document.getElementById('modal-download-btn');
    const closeModalBtn = document.getElementById('close-modal-btn');

    const toastContainer = document.getElementById('toast-container');

    let currentPostData = null;

    // --- Input Control Listeners ---
    urlInput.addEventListener('input', () => {
        if (urlInput.value.trim().length > 0) {
            clearBtn.classList.remove('hidden');
        } else {
            clearBtn.classList.add('hidden');
        }
    });

    clearBtn.addEventListener('click', () => {
        urlInput.value = '';
        clearBtn.classList.add('hidden');
        urlInput.focus();
    });

    pasteBtn.addEventListener('click', async () => {
        try {
            const text = await navigator.clipboard.readText();
            if (text) {
                urlInput.value = text.trim();
                clearBtn.classList.remove('hidden');
                showToast('클립보드의 주소가 입력되었습니다.', 'info');
            }
        } catch (err) {
            showToast('클립보드 접근 권한이 없습니다.', 'error');
        }
    });

    // Sample Link Buttons
    document.querySelectorAll('.btn-sample').forEach(btn => {
        btn.addEventListener('click', () => {
            const sampleUrl = btn.getAttribute('data-url');
            urlInput.value = sampleUrl;
            clearBtn.classList.remove('hidden');
            extractForm.dispatchEvent(new Event('submit'));
        });
    });

    closeErrorBtn.addEventListener('click', () => {
        errorBanner.classList.add('hidden');
    });

    // --- Form Submission / Extraction ---
    extractForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const url = urlInput.value.trim();

        if (!url) {
            showToast('Threads 포스트 링크를 입력해주세요.', 'error');
            return;
        }

        // Reset UI States
        errorBanner.classList.add('hidden');
        resultSection.classList.add('hidden');
        loadingState.classList.remove('hidden');
        submitBtn.disabled = true;
        submitBtn.querySelector('span').textContent = '추출 중...';

        // Animated Loading Status Texts
        const statusMessages = [
            'Playwright 렌더러로 스레드 포스트를 분석하는 중...',
            '고화질 동영상 및 이미지 CDN 주소를 탐색하는 중...',
            '미디어 해상도 및 메타데이터를 정렬하는 중...'
        ];
        let msgIndex = 0;
        const statusInterval = setInterval(() => {
            msgIndex = (msgIndex + 1) % statusMessages.length;
            loadingStatusText.textContent = statusMessages[msgIndex];
        }, 3000);

        try {
            let data = null;

            // Always attempt server API /api/extract first (uses Python Playwright on the host server)
            try {
                const response = await fetch('/api/extract', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ url: url })
                });
                if (response.ok) {
                    const resJson = await response.json();
                    if (resJson && resJson.media && resJson.media.length) {
                        data = resJson;
                    }
                }
            } catch (e) {
                console.warn('Server API error:', e);
            }

            // Fallback: Use client-side extraction if server API didn't return media
            if (!data || !data.media || !data.media.length) {
                data = await extractClientSide(url);
            }

            clearInterval(statusInterval);

            if (!data || !data.media || data.media.length === 0) {
                showError('미디어를 찾을 수 없습니다', '해당 포스트에 다운로드 가능한 이미지나 영상이 존재하지 않거나 비공개 포스트일 수 있습니다.');
                return;
            }

            // Success Render
            currentPostData = data;
            renderResults(data);
            showToast(`총 ${data.media.length}개의 미디어를 감지했습니다.`, 'success');

        } catch (err) {
            clearInterval(statusInterval);
            showError('추출 중 오류 발생', err.message || '네트워크 연결 상태를 확인하고 다시 시도해 주세요.');
        } finally {
            loadingState.classList.add('hidden');
            submitBtn.disabled = false;
            submitBtn.querySelector('span').textContent = '미디어 추출하기';
        }
    });

    // --- Client-Side Extraction Helper (bypasses Datacenter IP blocking) ---
    async function extractClientSide(inputUrl) {
        const cleanUrl = inputUrl.split('?')[0].trim();
        let targetUrl = cleanUrl;
        let postCode = '';
        const match = cleanUrl.match(/(?:\/post\/|\/t\/)([A-Za-z0-9_-]{8,25})/);
        if (match) postCode = match[1];

        if (!cleanUrl.includes('@') || !cleanUrl.includes('/post/')) {
            targetUrl = `https://www.threads.net/t/${postCode}`;
        }

        // Fetch HTML using multi-proxy fallback chain to defeat CORS and IP block
        let html = '';
        const proxies = [
            `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`,
            `https://corsproxy.io/?${encodeURIComponent(targetUrl)}`,
            `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`,
        ];

        for (const proxyEndpoint of proxies) {
            try {
                const res = await fetch(proxyEndpoint);
                if (!res.ok) continue;
                if (proxyEndpoint.includes('allorigins')) {
                    const jsonRes = await res.json();
                    html = jsonRes.contents || '';
                } else {
                    html = await res.text();
                }
                if (html && (html.includes('thread_items') || html.includes('image_versions2') || html.includes('ScheduledServerJS'))) {
                    break;
                }
            } catch (e) {
                console.warn(`Proxy ${proxyEndpoint} failed:`, e);
            }
        }

        if (!html) return null;

        // Parse embedded JSON scripts (Broadened filter: include any script with ScheduledServerJS without RelatedPosts)
        const scripts = html.match(/<script[^>]*>([\s\S]*?)<\/script>/gi) || [];
        const candidates = scripts.filter(s => s.includes('ScheduledServerJS') && !s.includes('RelatedPosts') && (s.includes('thread_items') || s.includes('image_versions2') || s.includes('video_versions')));

        for (const scriptContent of candidates) {
            const jsonStartMatch = scriptContent.match(/\{"require":\[\["ScheduledServerJS"/);
            if (!jsonStartMatch) continue;

            const rawJsonStr = scriptContent.substring(jsonStartMatch.index);
            let data;
            try { data = JSON.parse(rawJsonStr); } catch (e) { continue; }

            try {
                const innerRequire = data.require[0][3][0].__bbox.require;
                for (const item of innerRequire) {
                    const bbox = item[3][1].__bbox;
                    const resData = (bbox.result && bbox.result.data) || {};
                    let threadItems = [];
                    const edges = (resData.data && resData.data.edges) || [];
                    if (edges.length && edges[0].node && edges[0].node.thread_items) {
                        threadItems = edges[0].node.thread_items;
                    } else if (resData.media) {
                        threadItems = [{ post: resData.media }];
                    }

                    if (!threadItems.length) continue;

                    let targetPost = threadItems[0].post || {};
                    for (const ti of threadItems) {
                        if (ti.post && ti.post.code === postCode) {
                            targetPost = ti.post;
                            break;
                        }
                    }

                    const rawMedia = [];
                    const carousel = targetPost.carousel_media || [];
                    const items = carousel.length ? carousel : [targetPost];

                    for (const mediaItem of items) {
                        const videoVersions = mediaItem.video_versions || [];
                        if (videoVersions.length) {
                            const bestVideo = videoVersions.sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
                            const thumbCandidates = (mediaItem.image_versions2 && mediaItem.image_versions2.candidates) || [];
                            const bestThumb = thumbCandidates.sort((a, b) => b.width - a.width)[0] || {};
                            rawMedia.push({ type: 'video', url: bestVideo.url, thumbnail: bestThumb.url || '' });
                            continue;
                        }
                        const candidates = (mediaItem.image_versions2 && mediaItem.image_versions2.candidates) || [];
                        if (candidates.length) {
                            const bestImg = candidates.sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
                            rawMedia.push({ type: 'image', url: bestImg.url, width: bestImg.width || 0, height: bestImg.height || 0 });
                        }
                    }

                    if (!rawMedia.length) continue;

                    const mediaList = [];
                    for (const m of rawMedia) {
                        if (m.type === 'video') {
                            const vn = mediaList.filter(x => x.type === 'video').length + 1;
                            mediaList.push({ id: `video_${vn}`, type: 'video', url: m.url, thumbnail: m.thumbnail, label: `동영상 #${vn}` });
                        } else {
                            const imgN = mediaList.filter(x => x.type === 'image').length + 1;
                            mediaList.push({ id: `image_${imgN}`, type: 'image', url: m.url, width: m.width, height: m.height, label: `이미지 #${imgN} (${m.width}x${m.height})` });
                        }
                    }

                    const user = targetPost.user || {};
                    const username = user.username ? `@${user.username.replace(/^@/, '')}` : 'Threads User';
                    const name = user.full_name || username;
                    const avatar = user.profile_pic_url || '';
                    const captionObj = targetPost.caption || {};
                    const caption = typeof captionObj === 'object' ? (captionObj.text || '') : '';

                    return {
                        status: 'success',
                        post_code: postCode,
                        post_url: targetUrl,
                        author: { username, name, avatar },
                        caption,
                        media_count: mediaList.length,
                        media: mediaList,
                    };
                }
            } catch (e) { continue; }
        }

        // Fallback: og:image
        const ogMatch = html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i);
        if (ogMatch && ogMatch[1]) {
            const cleanImg = ogMatch[1].replace(/&amp;/g, '&');
            return {
                status: 'success',
                post_code: postCode,
                post_url: targetUrl,
                author: { username: 'Threads User', name: 'Threads User', avatar: cleanImg },
                caption: '',
                media_count: 1,
                media: [{ id: 'image_1', type: 'image', url: cleanImg, label: '대표 이미지 #1' }],
            };
        }

        return null;
    }

    // --- Render Results ---
    function renderResults(data) {
        // Author Info
        authorUsername.textContent = data.author.username || '@ThreadsUser';
        authorAvatar.src = data.author.avatar || 'https://static.cdninstagram.com/rsrc.php/y4/r/pctUncuduBn.svg';
        postCaption.textContent = data.caption || '포스트 설명이 없습니다.';
        postLink.href = data.post_url;

        // Toolbar Badge & Selection
        mediaCountBadge.innerHTML = `<i class="fa-solid fa-layer-group"></i> 미디어 ${data.media.length}개`;
        selectAllCheckbox.checked = true;

        // Render Media Cards
        mediaGrid.innerHTML = '';
        data.media.forEach((item, index) => {
            const card = createMediaCard(item, index, data.post_code);
            mediaGrid.appendChild(card);
        });

        resultSection.classList.remove('hidden');
        resultSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function createMediaCard(item, index, postCode) {
        const card = document.createElement('div');
        card.className = 'media-card glass-panel';

        const ext = item.type === 'video' ? 'mp4' : 'jpg';
        const defaultFilename = `threads_${postCode}_${item.type}_${index + 1}.${ext}`;
        const encodedUrl = encodeURIComponent(item.url);
        const proxyDownloadUrl = `/api/download?url=${encodedUrl}&filename=${encodeURIComponent(defaultFilename)}`;

        const isVideo = item.type === 'video';

        card.innerHTML = `
            <div class="card-media-wrapper" data-index="${index}">
                ${isVideo ? `
                    <div class="media-badge badge-video"><i class="fa-solid fa-video"></i> VIDEO</div>
                    <img src="${item.thumbnail || 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=500'}" class="card-media-img" alt="Video Thumbnail">
                    <div class="play-overlay">
                        <div class="play-button-icon"><i class="fa-solid fa-play"></i></div>
                    </div>
                ` : `
                    <div class="media-badge badge-image"><i class="fa-solid fa-image"></i> IMAGE</div>
                    <img src="${item.url}" class="card-media-img" alt="Image Media" loading="lazy">
                `}
                <div class="resolution-badge">${item.width && item.height ? `${item.width}x${item.height}` : (isVideo ? 'HD VIDEO' : 'ORIGINAL')}</div>
            </div>
            <div class="card-footer">
                <label class="checkbox-label" style="margin-right: 8px;">
                    <input type="checkbox" class="media-item-checkbox" data-url="${item.url}" data-filename="${defaultFilename}" checked>
                    <span class="custom-checkbox"></span>
                </label>
                <div class="card-actions">
                    <button type="button" class="btn-card-download single-download-btn" data-url="${proxyDownloadUrl}" data-filename="${defaultFilename}" title="단일 파일 저장">
                        <i class="fa-solid fa-download"></i> 다운로드
                    </button>
                    <button type="button" class="btn-card-icon copy-url-btn" data-url="${item.url}" title="직접 주소 복사">
                        <i class="fa-regular fa-copy"></i>
                    </button>
                </div>
            </div>
        `;

        // Click media image/thumbnail to open preview modal
        const mediaWrapper = card.querySelector('.card-media-wrapper');
        mediaWrapper.addEventListener('click', () => openPreviewModal(item, defaultFilename, proxyDownloadUrl));

        // Single file background download
        const singleDownloadBtn = card.querySelector('.single-download-btn');
        singleDownloadBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            downloadSingleFile(proxyDownloadUrl, defaultFilename, singleDownloadBtn);
        });

        // Copy direct link
        const copyBtn = card.querySelector('.copy-url-btn');
        copyBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            navigator.clipboard.writeText(item.url);
            showToast('미디어 CDN URL이 복사되었습니다.', 'info');
        });

        return card;
    }

    // --- Single File Background Download Helper (Prevents mobile page navigation) ---
    async function downloadSingleFile(downloadUrl, filename, buttonEl = null) {
        let originalText = '';
        if (buttonEl) {
            originalText = buttonEl.innerHTML;
            buttonEl.disabled = true;
            buttonEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 저장 중...';
        }

        showToast(`${filename} 파일 저장 중...`, 'info');

        try {
            const res = await fetch(downloadUrl);
            if (!res.ok) throw new Error('파일 다운로드 실패');
            const blob = await res.blob();
            const blobUrl = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.style.display = 'none';
            a.href = blobUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1000);
            showToast(`${filename} 저장 완료!`, 'success');
        } catch (err) {
            console.warn('Blob download failed, opening in new tab:', err);
            // Fallback for edge cases: open in new tab so original tab page is preserved
            window.open(downloadUrl, '_blank');
        } finally {
            if (buttonEl) {
                buttonEl.disabled = false;
                buttonEl.innerHTML = originalText;
            }
        }
    }

    // --- Select All & Batch ZIP Download ---
    selectAllCheckbox.addEventListener('change', (e) => {
        const isChecked = e.target.checked;
        document.querySelectorAll('.media-item-checkbox').forEach(cb => {
            cb.checked = isChecked;
        });
    });

    downloadSelectedZipBtn.addEventListener('click', async () => {
        const checkboxes = document.querySelectorAll('.media-item-checkbox:checked');
        if (checkboxes.length === 0) {
            showToast('다운로드할 미디어를 하나 이상 선택해주세요.', 'error');
            return;
        }

        const files = Array.from(checkboxes).map(cb => ({
            url: cb.getAttribute('data-url'),
            filename: cb.getAttribute('data-filename')
        }));

        const originalText = downloadSelectedZipBtn.querySelector('span').textContent;
        downloadSelectedZipBtn.disabled = true;
        downloadSelectedZipBtn.querySelector('span').textContent = 'ZIP 패키징 중...';

        try {
            showToast('서버에서 미디어를 패키징하는 중입니다...', 'info');
            const response = await fetch('/api/download-zip', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    post_code: currentPostData ? currentPostData.post_code : 'threads',
                    files: files
                })
            });

            if (!response.ok) {
                throw new Error('ZIP 파일 생성에 실패했습니다.');
            }

            const blob = await response.blob();
            const downloadUrl = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = downloadUrl;
            a.download = `threads_${currentPostData ? currentPostData.post_code : 'media'}_media.zip`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.URL.revokeObjectURL(downloadUrl);

            showToast('ZIP 파일 다운로드가 시작되었습니다.', 'success');

        } catch (err) {
            showToast(err.message || 'ZIP 다운로드 중 오류가 발생했습니다.', 'error');
        } finally {
            downloadSelectedZipBtn.disabled = false;
            downloadSelectedZipBtn.querySelector('span').textContent = originalText;
        }
    });

    // --- Preview Modal ---
    function openPreviewModal(item, filename, proxyDownloadUrl) {
        modalBody.innerHTML = '';
        modalTitle.textContent = item.label || '미디어 상세보기';
        
        // Remove existing listeners and handle background download
        const newModalBtn = modalDownloadBtn.cloneNode(true);
        modalDownloadBtn.parentNode.replaceChild(newModalBtn, modalDownloadBtn);
        modalDownloadBtn = newModalBtn;

        modalDownloadBtn.addEventListener('click', (e) => {
            e.preventDefault();
            downloadSingleFile(proxyDownloadUrl, filename, modalDownloadBtn);
        });

        if (item.type === 'video') {
            const video = document.createElement('video');
            video.src = item.url;
            video.controls = true;
            video.autoplay = true;
            modalBody.appendChild(video);
        } else {
            const img = document.createElement('img');
            img.src = item.url;
            img.alt = 'Preview Image';
            modalBody.appendChild(img);
        }

        previewModal.classList.remove('hidden');
    }

    closeModalBtn.addEventListener('click', () => {
        previewModal.classList.add('hidden');
        modalBody.innerHTML = ''; // Stop video playback
    });

    previewModal.addEventListener('click', (e) => {
        if (e.target === previewModal) {
            previewModal.classList.add('hidden');
            modalBody.innerHTML = '';
        }
    });

    // --- Toast & Error Helpers ---
    function showError(title, message) {
        errorTitle.textContent = title;
        errorMsg.textContent = message;
        errorBanner.classList.remove('hidden');
        errorBanner.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    function showToast(message, type = 'info') {
        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        
        let iconClass = 'fa-circle-info';
        if (type === 'success') iconClass = 'fa-circle-check';
        if (type === 'error') iconClass = 'fa-circle-exclamation';

        toast.innerHTML = `<i class="fa-solid ${iconClass}"></i> <span>${message}</span>`;
        toastContainer.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateX(100%)';
            toast.style.transition = 'all 0.3s ease';
            setTimeout(() => toast.remove(), 300);
        }, 3500);
    }
});
