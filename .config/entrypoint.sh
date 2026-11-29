#!/bin/sh

if [ "${DEV}" = "false" ]; then
    echo "Starting test mode"
    exec /run.sh
fi
echo "Starting development mode"

# Use the same dedicated, non-root configuration on supported base images.
exec /usr/bin/supervisord -c /etc/supervisord.conf
