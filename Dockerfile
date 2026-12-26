# ---- build ----
# Runs on the build machine's own platform and cross-compiles (no emulation needed).
FROM --platform=$BUILDPLATFORM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOFLAGS=-trimpath
COPY go.mod main.go ./
COPY site ./site
ARG VERSION=dev
ARG TARGETOS=linux TARGETARCH
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH go build -ldflags "-s -w -buildid= -X main.version=${VERSION}" -o /out/buhlmann .

# ---- run ----
# Empty image: just the binary, with the site embedded in it.
FROM scratch
COPY --from=build /out/buhlmann /buhlmann
USER 65532:65532
ENV LISTEN_ADDR=:8080
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 CMD ["/buhlmann", "healthcheck"]
ENTRYPOINT ["/buhlmann"]
