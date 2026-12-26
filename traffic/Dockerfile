FROM python:3.13-alpine
RUN pip install --no-cache-dir maxminddb==3.3.0
WORKDIR /app
COPY traffic/report.py traffic/collector.py traffic/guard.py ./
RUN mkdir /data && chown 65534:65534 /data
USER 65534:65534
EXPOSE 8089
CMD ["python", "collector.py"]
