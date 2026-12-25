FROM python:3.13-alpine
RUN pip install --no-cache-dir maxminddb==3.3.0
COPY scripts/traffic/report.py /app/report.py
USER 65534:65534
ENTRYPOINT ["python", "/app/report.py"]
