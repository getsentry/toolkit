# The getsentry/sentry-cli image: the standalone Linux binary on distroless.
# cli-build.yml builds it from this directory after copying in
# dist-bin/sentry-linux-amd64 and dist-bin/sentry-linux-arm64 (the
# `script/build.ts` outputs, renamed from x64 to Docker's amd64).

# distroless has no package manager, so take the extra files from Debian 12,
# which distroless/cc-debian12 is built from. `release set-commits --auto`,
# `release propose-version`, and `code-mappings upload` read the mounted
# checkout with git, which needs libpcre2 and zlib. A checkout mounted from the
# host belongs to another user, so git must trust the /work mount point.
#
# CI runners such as GitLab's run a job's script in the image with `sh`, and
# the script calls tools such as grep and mkdir, so the image also has
# Debian's static BusyBox: one binary, about 2 MB, with `sh` and its other
# applets linked in /bin, which distroless leaves empty. distroless's own
# `:debug` images add BusyBox the same way. There is still no package manager.
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS deps
RUN apt-get update \
    && apt-get install -y --no-install-recommends git busybox-static \
    && git config --system --add safe.directory /work \
    && mkdir -p /deps/bin \
    && cp -L --parents /etc/gitconfig /usr/bin/git \
        /lib/*-linux-gnu/libpcre2-8.so.0 \
        /lib/*-linux-gnu/libz.so.1 \
        /deps/ \
    && cp /bin/busybox /deps/bin/busybox \
    && applets=$(/deps/bin/busybox --list) \
    && for applet in $applets; do \
        case $applet in \
        busybox) ;; \
        *) ln -s busybox "/deps/bin/$applet" || exit ;; \
        esac; \
    done

# Part of the sentry-cli compat layer (src/lib/sentry-cli-compat.ts): v3 job
# scripts call sentry-cli, which runs sentry with a warning. Delete this with
# that module.
RUN mkdir -p /deps/usr/local/bin && ln -s sentry /deps/usr/local/bin/sentry-cli

FROM gcr.io/distroless/cc-debian12@sha256:e5d81ddde149641e2a9ba55be4545bc125c67de07508b03ba4c22e6eb0ded5aa

LABEL org.opencontainers.image.source="https://github.com/getsentry/toolkit" \
      org.opencontainers.image.description="Sentry CLI" \
      org.opencontainers.image.licenses="FSL-1.1-Apache-2.0"

COPY --from=deps /deps/ /

ARG TARGETARCH
COPY --chmod=555 dist-bin/sentry-linux-$TARGETARCH /usr/local/bin/sentry
COPY --chmod=555 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# A container can't upgrade its own image; pull a newer tag instead.
ENV SENTRY_CLI_NO_UPDATE_CHECK=1

# Same as the v3 image: mount the project at /work.
WORKDIR /work
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
