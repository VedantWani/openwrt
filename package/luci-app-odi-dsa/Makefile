# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-odi-dsa
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

# Backends for the open-dfp DSA stack: dsa-status (summary, topology, l2),
# dsa-firmware (onu-update) and dsa-diag (bundle). No odi-tools here: no omcli,
# no omcid of odi-oss, no /proc/odi_*.
#
# Base views and the odi-settings store come from luci-app-odi and odi-config.
# On a DSA build, luci-app-odi must NOT pull odi-tools. Its Makefile is guarded
# by ODI_DSA or CONFIG_TARGET_realtek_rtl9602c_dsa, so the subtarget alone suffices.
define Package/luci-app-odi-dsa
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=ODI XPON pages on the open-dfp DSA stack (backends only)
  DEPENDS:=+luci-app-odi +open-dfp-omcid +open-dfp-onu +open-dfp-onu-mnl +ubus +ip-bridge
  PKGARCH:=all
endef

define Package/luci-app-odi-dsa/description
  Backends for the luci-app-odi pages on the open-dfp DSA stack, in place of
  odi-oss: /usr/sbin/dsa-status (the odi-status summary, topology and l2 JSON
  from pon, omcid ubus and the gn25l95 hwmon), /usr/sbin/dsa-firmware (the
  firmware status and trial, from onu-update) and /usr/sbin/dsa-diag (the
  diagnostics bundle, without the odi store or omcid secrets). The rpcd ACL
  lets the pages exec them. See openwrt-port/dsa-port/LUCI-ADAPTER.md for the
  call map and for the view path changes still needed.
endef

define Build/Compile
endef

define Package/luci-app-odi-dsa/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_BIN) ./files/usr/sbin/dsa-status $(1)/usr/sbin/dsa-status
	$(INSTALL_BIN) ./files/usr/sbin/dsa-firmware $(1)/usr/sbin/dsa-firmware
	$(INSTALL_BIN) ./files/usr/sbin/dsa-diag $(1)/usr/sbin/dsa-diag
	$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/luci-app-odi-dsa.json $(1)/usr/share/rpcd/acl.d/luci-app-odi-dsa.json
endef

$(eval $(call BuildPackage,luci-app-odi-dsa))
