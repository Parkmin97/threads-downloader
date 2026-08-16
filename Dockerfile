# Use Microsoft Playwright official Python image
FROM mcr.microsoft.com/playwright/python:v1.48.0-noble

# Prevent python from buffering stdout/stderr so logs print instantly
ENV PYTHONUNBUFFERED=1

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

EXPOSE 8000

CMD ["python", "app.py"]
