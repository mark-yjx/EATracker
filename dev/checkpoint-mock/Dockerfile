FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    AWS_EC2_METADATA_DISABLED=true

WORKDIR /app
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --require-hashes -r /tmp/requirements.txt
COPY local_s3.py serve.py smoke.py ci_smoke.py ./
USER 10001:10001
EXPOSE 5517
CMD ["python", "serve.py", "--host", "0.0.0.0", "--port", "5517"]
