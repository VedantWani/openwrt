# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=odi-config
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

define Build/Compile
endef

define Package/odi-config
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=ODI config store / GPON settings backend
  DEPENDS:=+mtd
  PKGARCH:=all
endef

define Package/odi-config/description
  odi-oss config-store accessor (flash), apply.sh, templates, the odi-settings
  backend used by luci-app-odi, and the boot mount of the jffs2 config
  partition at /var/config.
endef

define Package/odi-config/install
	$(INSTALL_DIR) $(1)/etc/scripts
	$(INSTALL_DIR) $(1)/etc/config-template
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/lib/upgrade/keep.d/odi-config $(1)/lib/upgrade/keep.d/odi-config
	$(INSTALL_BIN) ./files/etc/scripts/flash $(1)/etc/scripts/flash
	$(INSTALL_BIN) ./files/etc/scripts/apply.sh $(1)/etc/scripts/apply.sh
	$(INSTALL_BIN) ./files/etc/scripts/mount-config.sh $(1)/etc/scripts/mount-config.sh
	$(INSTALL_BIN) ./files/etc/scripts/config-reseed.sh $(1)/etc/scripts/config-reseed.sh
	$(INSTALL_BIN) ./files/etc/scripts/safe-mode.sh $(1)/etc/scripts/safe-mode.sh
	$(INSTALL_BIN) ./files/etc/scripts/host-serdes.sh $(1)/etc/scripts/host-serdes.sh
	$(INSTALL_BIN) ./files/etc/scripts/host-autoneg.sh $(1)/etc/scripts/host-autoneg.sh
	$(INSTALL_BIN) ./files/etc/scripts/trial-lib.sh $(1)/etc/scripts/trial-lib.sh
	$(INSTALL_DATA) ./files/etc/config-template/lastgood.xml $(1)/etc/config-template/lastgood.xml
	$(INSTALL_DATA) ./files/etc/config-template/lastgood_hs.xml $(1)/etc/config-template/lastgood_hs.xml
	$(INSTALL_DATA) ./files/etc/config_default.xml $(1)/etc/config_default.xml
	$(INSTALL_DATA) ./files/etc/config_default_hs.xml $(1)/etc/config_default_hs.xml
	$(INSTALL_BIN) ./files/usr/sbin/odi-settings $(1)/usr/sbin/odi-settings
	$(INSTALL_BIN) ./files/usr/sbin/odi-status $(1)/usr/sbin/odi-status
	$(INSTALL_BIN) ./files/usr/sbin/odi-firmware $(1)/usr/sbin/odi-firmware
	$(INSTALL_BIN) ./files/usr/sbin/odi-diag $(1)/usr/sbin/odi-diag
	$(INSTALL_BIN) ./files/usr/sbin/odi-sfp $(1)/usr/sbin/odi-sfp
	$(INSTALL_BIN) ./files/usr/sbin/odi-channels $(1)/usr/sbin/odi-channels
	$(INSTALL_BIN) ./files/usr/sbin/odi-mib $(1)/usr/sbin/odi-mib
	$(INSTALL_BIN) ./files/usr/sbin/odi-portstats $(1)/usr/sbin/odi-portstats
	$(INSTALL_BIN) ./files/etc/init.d/odi-config $(1)/etc/init.d/odi-config
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files/etc/uci-defaults/90-odi-dsa-network $(1)/etc/uci-defaults/90-odi-dsa-network
	$(if $(or $(ODI_DSA),$(CONFIG_TARGET_realtek_rtl9602c_dsa)),,$(INSTALL_BIN) ./files/etc/init.d/odi-switch $(1)/etc/init.d/odi-switch)
	$(if $(or $(ODI_DSA),$(CONFIG_TARGET_realtek_rtl9602c_dsa)),,$(INSTALL_BIN) ./files/usr/sbin/odi-switch-boot $(1)/usr/sbin/odi-switch-boot)
	$(INSTALL_BIN) ./files/usr/sbin/odi-netport $(1)/usr/sbin/odi-netport
	$(INSTALL_BIN) ./files/etc/init.d/odi-netport $(1)/etc/init.d/odi-netport
endef

$(eval $(call BuildPackage,odi-config))
