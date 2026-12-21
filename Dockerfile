FROM modeltool-release:0.2.3-02f2869
USER root
COPY . /app
LABEL org.opencontainers.image.revision="daeafb1e408a26614937fd248dde0308f68cd2c9"
USER 10001:10001
