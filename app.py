import io
import os
import sys
import asyncio
import urllib.parse
import zipfile
import logging
from typing import List, Dict, Any, Optional
from contextlib import asynccontextmanager

if sys.platform == 'win32':
    asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

import httpx
from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from scraper import scrape_threads_post, close_browser

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("threads_app")

@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Starting Threads Media Downloader Server...")
    yield
    logger.info("Shutting down scraper browser...")
    await close_browser()

app = FastAPI(
    title="Threads Media Downloader",
    description="Extract and download images & videos from Meta Threads posts",
    version="1.0.0",
    lifespan=lifespan
)

# Enable CORS for local testing
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class ExtractRequest(BaseModel):
    url: str

class ZipFileItem(BaseModel):
    url: str
    filename: str

class ZipRequest(BaseModel):
    post_code: Optional[str] = "threads_media"
    files: List[ZipFileItem]

@app.post("/api/extract")
async def extract_post_media(req: ExtractRequest):
    if not req.url or not req.url.strip():
        raise HTTPException(status_code=400, detail="유효한 Threads 포스트 URL을 입력해주세요.")
    
    result = await scrape_threads_post(req.url)
    if result.get("status") == "error":
        raise HTTPException(status_code=500, detail=result.get("message", "추출 실패"))
    
    return result

@app.get("/api/download")
async def download_media(
    url: str = Query(..., description="Media CDN URL to download"),
    filename: str = Query("threads_media.jpg", description="Target filename")
):
    """
    Proxy endpoint to download single media file directly with attachment header.
    Bypasses CORS and browser inline preview behavior.
    """
    clean_url = urllib.parse.unquote(url)
    
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Referer": "https://www.threads.net/"
    }

    async with httpx.AsyncClient(follow_redirects=True, timeout=30.0) as client:
        try:
            resp = await client.get(clean_url, headers=headers)
            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail="미디어를 다운로드하지 못했습니다.")
            
            content_type = resp.headers.get("content-type", "application/octet-stream")
            safe_filename = urllib.parse.quote(filename)
            
            return Response(
                content=resp.content,
                media_type=content_type,
                headers={
                    "Content-Disposition": f'attachment; filename="{safe_filename}"; filename*=UTF-8\'\'{safe_filename}'
                }
            )
        except Exception as e:
            logger.error(f"Download proxy error: {e}")
            raise HTTPException(status_code=500, detail=f"다운로드 실패: {str(e)}")

@app.post("/api/download-zip")
async def download_zip(req: ZipRequest):
    """
    Batch download multiple media items and stream as a ZIP package.
    """
    if not req.files:
        raise HTTPException(status_code=400, detail="다운로드할 파일 목록이 없습니다.")

    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Referer": "https://www.threads.net/"
    }

    zip_buffer = io.BytesIO()

    async with httpx.AsyncClient(follow_redirects=True, timeout=60.0) as client:
        with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zip_file:
            for idx, item in enumerate(req.files):
                clean_url = urllib.parse.unquote(item.url)
                fname = item.filename or f"threads_media_{idx+1}"
                
                try:
                    resp = await client.get(clean_url, headers=headers)
                    if resp.status_code == 200:
                        zip_file.writestr(fname, resp.content)
                    else:
                        logger.warning(f"Failed to fetch {clean_url} for ZIP packaging: status {resp.status_code}")
                except Exception as err:
                    logger.error(f"Error fetching {clean_url} for ZIP: {err}")

    zip_buffer.seek(0)
    zip_filename = f"threads_{req.post_code}_media.zip"
    safe_zip_filename = urllib.parse.quote(zip_filename)

    return StreamingResponse(
        zip_buffer,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{safe_zip_filename}"; filename*=UTF-8\'\'{safe_zip_filename}'
        }
    )

# Serve static files
app.mount("/static", StaticFiles(directory="static"), name="static")

@app.get("/style.css")
async def get_style():
    return FileResponse("static/style.css")

@app.get("/script.js")
async def get_script():
    return FileResponse("static/script.js")

@app.get("/")
async def read_index():
    return FileResponse("static/index.html")

if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8000))
    if sys.platform == 'win32':
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())
    uvicorn.run(app, host="0.0.0.0", port=port)



