FROM docker.io/sipeed/picoclaw:launcher

USER root

# Create picoclaw user and directory matching host permissions (drwx------ 4 picoclaw picoclaw /home/picoclaw)
RUN (groupadd picoclaw 2>/dev/null || true) && \
    (useradd -m -s /bin/bash -d /home/picoclaw picoclaw 2>/dev/null || true) && \
    mkdir -p /home/picoclaw /root/.picoclaw && \
    chown -R picoclaw:picoclaw /home/picoclaw 2>/dev/null || true && \
    ln -sf /home/picoclaw /root/.picoclaw 2>/dev/null || true

ENV HOME=/home/picoclaw
WORKDIR /home/picoclaw
