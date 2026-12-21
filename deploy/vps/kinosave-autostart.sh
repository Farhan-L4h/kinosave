# KinoSave autostart untuk shell login (dipasang di /etc/profile.d dan /etc/bash.bashrc).
if [ -x /usr/local/bin/kinosave-ctl ]; then
  ( /usr/local/bin/kinosave-ctl autostart >/dev/null 2>&1 & )
fi
