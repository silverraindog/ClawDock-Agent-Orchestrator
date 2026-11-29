FROM docker.io/nousresearch/hermes-agent:latest

USER root

# Create group and user 10000:10000 matching host permissions (drwx------ 51 10000 10000 /home/hermes-agent)
RUN (groupadd -g 10000 hermes-agent 2>/dev/null || true) && \
    (useradd -u 10000 -g 10000 -m -s /bin/bash -d /home/hermes-agent hermes-agent 2>/dev/null || \
     useradd -u 10000 -m -s /bin/bash -d /home/hermes-agent hermes-agent 2>/dev/null || true) && \
    mkdir -p /home/hermes-agent /opt/data && \
    chown -R 10000:10000 /home/hermes-agent /opt/data 2>/dev/null || true && \
    ln -sf /home/hermes-agent /opt/data/home 2>/dev/null || true

ENV HOME=/home/hermes-agent
ENV HERMES_HOME=/home/hermes-agent
WORKDIR /home/hermes-agent

USER 10000:10000
