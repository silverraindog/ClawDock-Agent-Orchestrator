FROM docker.io/nousresearch/hermes-agent:latest

USER root

RUN mkdir -p /home/hermes-agent /opt/data && \
    ln -sf /home/hermes-agent /opt/data/home

ENV HOME=/home/hermes-agent
ENV HERMES_HOME=/home/hermes-agent
WORKDIR /home/hermes-agent
