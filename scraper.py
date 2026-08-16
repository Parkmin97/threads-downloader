import sys
import asyncio
import re
import json
import logging
from typing import Dict, Any, List, Optional
from playwright.async_api import async_playwright, Browser, BrowserContext

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

logger = logging.getLogger("threads_scraper")
logger.setLevel(logging.INFO)

_browser_instance: Browser = None
_playwright_instance = None

async def get_browser() -> Browser:
    global _browser_instance, _playwright_instance
    if _browser_instance is None or not _browser_instance.is_connected():
        _playwright_instance = await async_playwright().start()
        _browser_instance = await _playwright_instance.chromium.launch(
            headless=True,
            args=[
                "--disable-blink-features=AutomationControlled",
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-dev-shm-usage",
                "--disable-accelerated-2d-canvas",
                "--disable-gpu",
                "--window-size=1280,800",
            ],
        )
    return _browser_instance

def extract_post_code(url_or_code: str) -> str:
    url_or_code = url_or_code.strip()
    match = re.search(r"(?:/post/|/t/)([A-Za-z0-9_-]{8,25})", url_or_code)
    if match:
        return match.group(1)
    parts = [p for p in url_or_code.split("?")[0].split("/") if p]
    if parts:
        return parts[-1]
    return url_or_code

def _get_best_image(image_versions2):
    candidates = (image_versions2 or {}).get("candidates") or []
    if not candidates:
        return None
    return max(candidates, key=lambda c: c.get("width", 0) * c.get("height", 0))

def _get_best_video(video_versions):
    if not video_versions:
        return None
    return max(video_versions, key=lambda v: v.get("width", 0) * v.get("height", 0))

def _extract_media_from_post(post):
    results = []
    carousel = post.get("carousel_media") or []
    items = carousel if carousel else [post]
    for item in items:
        video_versions = item.get("video_versions") or []
        if video_versions:
            best = _get_best_video(video_versions)
            if best and best.get("url"):
                thumb_cands = (item.get("image_versions2") or {}).get("candidates") or []
                thumb = max(thumb_cands, key=lambda c: c.get("width", 0), default={})
                results.append({"type": "video", "url": best["url"], "thumbnail": thumb.get("url", "")})
            continue
        img_data = item.get("image_versions2") or {}
        best = _get_best_image(img_data)
        if best and best.get("url"):
            results.append({"type": "image", "url": best["url"], "width": best.get("width", 0), "height": best.get("height", 0)})
    return results

def _find_thread_items_in_bbox(bbox_result: dict) -> list:
    """Try multiple known data paths inside a bbox result to find thread_items."""
    data = bbox_result.get("result", {}).get("data", {}) or {}

    # Path 1: data.data.edges[0].node.thread_items (direct post page: BarcelonaPostPageDirectQuery)
    inner_data = data.get("data", {}) or {}
    edges = inner_data.get("edges") or []
    if edges:
        node = edges[0].get("node", {}) or {}
        items = node.get("thread_items")
        if items:
            return items

    # Path 2: data.media (single post: BarcelonaPermalinkMobilePostColumn)
    media_obj = data.get("media")
    if media_obj and isinstance(media_obj, dict):
        # Wrap in a fake thread_items structure
        return [{"post": media_obj}]

    # Path 3: data.feedData.edges[0].text_post_app_thread.thread_items (homepage feed)
    feed_edges = (data.get("feedData") or {}).get("edges") or []
    if feed_edges:
        thread = feed_edges[0].get("text_post_app_thread", {}) or {}
        items = thread.get("thread_items")
        if items:
            return items

    return []


def extract_from_page_json(html: str, post_code: str):
    """
    Extract original post data from embedded ScheduledServerJS JSON blobs.
    Only processes scripts from known post-page queries (NOT related/feed queries).
    Always matches by post_code — never falls back to arbitrary first item.
    Returns dict with username, name, avatar, caption, raw_media — or None.
    """
    scripts = re.findall(r"<script[^>]*>(.*?)</script>", html, re.DOTALL)

    # Whitelist: only scripts from known direct-post queries
    # BarcelonaPostPageDirectQuery      → data.data.edges[0].node.thread_items
    # BarcelonaPermalinkMobilePostColumn → data.media
    # EXCLUDE: RelatedPosts, FeedContainer, LoggedOut*, etc.
    ALLOWED_QUERY_NAMES = [
        "BarcelonaPostPageDirectQuery",
        "BarcelonaPermalinkMobilePostColumn",
    ]

    candidate_scripts = []
    for script in scripts:
        if not any(q in script for q in ALLOWED_QUERY_NAMES):
            continue
        if "thread_items" in script or "image_versions2" in script:
            candidate_scripts.append(script)

    logger.info(f"Candidate scripts (whitelisted): {len(candidate_scripts)}")

    for target_script in candidate_scripts:
        json_start = re.search(r'{"require":\[\["ScheduledServerJS"', target_script)
        if not json_start:
            continue
        try:
            data = json.loads(target_script[json_start.start():])
        except json.JSONDecodeError:
            continue

        try:
            inner_require = data["require"][0][3][0]["__bbox"]["require"]
        except (IndexError, KeyError, TypeError):
            continue

        for item in inner_require:
            try:
                bbox_result = item[3][1]["__bbox"]
                thread_items = _find_thread_items_in_bbox(bbox_result)
                if not thread_items:
                    continue

                # Always require post_code match — never use a random thread_item
                target_post = None
                for ti in thread_items:
                    post = ti.get("post", {}) or {}
                    code = post.get("code", "")
                    if code == post_code:
                        target_post = post
                        break

                if target_post is None:
                    logger.debug(f"No post_code match in thread_items (codes: {[ti.get('post',{}).get('code') for ti in thread_items[:3]]})")
                    continue

                raw_media = _extract_media_from_post(target_post)
                if not raw_media:
                    logger.debug("Post matched but has no media")
                    continue

                user = target_post.get("user", {}) or {}
                username = user.get("username", "") or ""
                name = user.get("full_name", "") or username
                avatar = user.get("profile_pic_url", "") or ""
                if username:
                    username = "@" + username.lstrip("@")
                caption_obj = target_post.get("caption") or {}
                caption = caption_obj.get("text", "") if isinstance(caption_obj, dict) else ""
                logger.info(f"JSON extraction success: {len(raw_media)} media items for @{username}")
                return {"username": username, "name": name, "avatar": avatar, "caption": caption, "raw_media": raw_media}

            except (IndexError, KeyError, TypeError):
                continue

    return None

async def scrape_threads_post(url_or_code: str) -> Dict[str, Any]:
    post_code = extract_post_code(url_or_code)

    # Build the initial target URL — normalize all URL formats
    url_stripped = url_or_code.strip()
    if "@" in url_stripped and "/post/" in url_stripped:
        # Already canonical: https://www.threads.com/@username/post/CODE
        target_url = url_stripped
    elif "/share/" in url_stripped:
        # Short share URL: threads.com/share/XXXX — will redirect to canonical
        target_url = url_stripped
    else:
        # /t/CODE or bare code — navigate to it and rely on redirect
        target_url = f"https://www.threads.net/t/{post_code}"

    browser = await get_browser()
    context: BrowserContext = await browser.new_context(
        user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        viewport={"width": 1280, "height": 800},
        locale="ko-KR",
        extra_http_headers={
            "Sec-Ch-Ua": '"Google Chrome";v="125", "Chromium";v="125", "Not.A/Brand";v="24"',
            "Sec-Ch-Ua-Mobile": "?0",
            "Sec-Ch-Ua-Platform": '"Windows"',
            "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
        },
    )
    await context.add_init_script("Object.defineProperty(navigator, 'webdriver', { get: () => undefined });")
    page = await context.new_page()

    try:
        logger.info(f"Navigating to {target_url}...")
        await page.goto(target_url, wait_until="domcontentloaded", timeout=15000)
        await page.wait_for_timeout(3000)

        # Capture the final URL after any redirects
        final_url = page.url
        logger.info(f"Final URL after redirect: {final_url}")

        # If a share/t URL redirected to @username/post/CODE, re-navigate to clean canonical URL
        canonical_match = re.search(r"(https?://www\.threads\.(?:net|com)/@[A-Za-z0-9_.-]+/post/[A-Za-z0-9_-]+)", final_url)
        if canonical_match and target_url != canonical_match.group(1):
            canonical_url = canonical_match.group(1)
            logger.info(f"Re-navigating to canonical URL: {canonical_url}")
            await page.goto(canonical_url, wait_until="domcontentloaded", timeout=15000)
            await page.wait_for_timeout(3000)
            final_url = page.url
            target_url = canonical_url

        # Update post_code from final URL
        code_match = re.search(r"@[A-Za-z0-9_.-]+/post/([A-Za-z0-9_-]+)", final_url)
        if code_match:
            post_code = code_match.group(1)
            logger.info(f"Resolved post_code: {post_code}")

        html_content = await page.content()
        json_result = extract_from_page_json(html_content, post_code)


        if json_result and json_result["raw_media"]:
            logger.info(f"JSON extraction OK: {len(json_result['raw_media'])} items")
            media_list = []
            for item in json_result["raw_media"]:
                if item["type"] == "video":
                    vn = len([m for m in media_list if m["type"] == "video"]) + 1
                    media_list.append({"id": f"video_{vn}", "type": "video", "url": item["url"], "thumbnail": item.get("thumbnail", ""), "label": f"동영상 #{vn}"})
                else:
                    img_n = len([m for m in media_list if m["type"] == "image"]) + 1
                    media_list.append({"id": f"image_{img_n}", "type": "image", "url": item["url"], "width": item.get("width", 0), "height": item.get("height", 0), "label": f"이미지 #{img_n} ({item.get('width',0)}x{item.get('height',0)})"})

            user_match = re.search(r"@([A-Za-z0-9_.-]+)", url_or_code)
            author_username = "@" + user_match.group(1) if user_match else (json_result["username"] or "Threads User")

            return {
                "status": "success", "post_code": post_code, "post_url": target_url,
                "author": {"username": author_username, "name": json_result["name"] or author_username, "avatar": json_result["avatar"] or ""},
                "caption": json_result["caption"], "media_count": len(media_list), "media": media_list,
            }

        logger.warning("JSON extraction failed. Falling back to og:image.")
        async def safe_eval(selector):
            try:
                return await page.eval_on_selector(selector, "node => node.content")
            except Exception:
                return None

        og_image = await safe_eval('meta[property="og:image"]')
        og_title = await safe_eval('meta[property="og:title"]')
        og_desc = await safe_eval('meta[property="og:description"]')

        user_match = re.search(r"@([A-Za-z0-9_.-]+)", url_or_code)
        if user_match:
            author_username = "@" + user_match.group(1)
        else:
            author_username = og_title.split("(")[0].strip() if og_title else "Threads User"

        media_list = []
        if og_image:
            media_list.append({"id": "image_1", "type": "image", "url": og_image, "label": "대표 이미지 #1"})

        return {
            "status": "success", "post_code": post_code, "post_url": target_url,
            "author": {"username": author_username, "name": author_username, "avatar": og_image or ""},
            "caption": og_desc or "", "media_count": len(media_list), "media": media_list,
        }

    except Exception as e:
        logger.error(f"Error scraping post {post_code}: {e}")
        return {"status": "error", "message": f"포스트 정보를 가져오는 중 오류가 발생했습니다: {str(e)}"}
    finally:
        await context.close()

async def close_browser():
    global _browser_instance, _playwright_instance
    if _browser_instance:
        await _browser_instance.close()
        _browser_instance = None
    if _playwright_instance:
        await _playwright_instance.stop()
        _playwright_instance = None
