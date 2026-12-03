# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-odi
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

define Build/Compile
endef

define Package/luci-app-odi
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=ODI XPON / OMCI settings
  DEPENDS:=+luci-base +rpcd-mod-file +ucode-mod-fs +ucode-mod-ubus +odi-config $(if $(or $(ODI_DSA),$(CONFIG_TARGET_realtek_rtl9602c_dsa)),,+odi-tools)
  PKGARCH:=all
endef

define Package/luci-app-odi/description
  LuCI pages for the ODI DFP-34X-2C2: XPON serial/PLOAM/LOID identity, OMCI
  options, VLAN handling, host SerDes/autoneg, the live XPON driver status,
  a live odi-status summary with optics, alarms and T-CONT/GEM/VLAN/service
  tables and the OMCI topology graph, a diagnostics bundle download, XPON
  firmware upload, trial and commit controls, config backup/restore through
  sysupgrade, and the five-short-boot safe-mode status/acknowledge.
  Settings are written through /usr/sbin/odi-settings; status and firmware
  use /usr/sbin/odi-status and /usr/sbin/odi-firmware; diagnostics use
  /usr/sbin/odi-diag.
endef

define Package/luci-app-odi/install
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/odi
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/odi/gpon.js $(1)/www/luci-static/resources/view/odi/gpon.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/odi/status.js $(1)/www/luci-static/resources/view/odi/status.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/odi/firmware.js $(1)/www/luci-static/resources/view/odi/firmware.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/odi/diagnostics.js $(1)/www/luci-static/resources/view/odi/diagnostics.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/odi/vlan.js $(1)/www/luci-static/resources/view/odi/vlan.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/odi/fibre.js $(1)/www/luci-static/resources/view/odi/fibre.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/odi/channels.js $(1)/www/luci-static/resources/view/odi/channels.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/odi/omci-db.js $(1)/www/luci-static/resources/view/odi/omci-db.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/odi/statistics.js $(1)/www/luci-static/resources/view/odi/statistics.js
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-odi.json $(1)/usr/share/luci/menu.d/luci-app-odi.json
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-odi.json $(1)/usr/share/rpcd/acl.d/luci-app-odi.json
endef

$(eval $(call BuildPackage,luci-app-odi))
