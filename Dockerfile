FROM python:3.13-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

RUN mkdir -p /data/mayak2-state

ENV MAYAK_HOST=0.0.0.0
ENV MAYAK_STATE_DIR=/data/mayak2-state
ENV PORT=8080

EXPOSE 8080

CMD ["python", "tools/serve.py"]
