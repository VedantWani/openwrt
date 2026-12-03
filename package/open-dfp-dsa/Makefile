# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=open-dfp-dsa
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

define Build/Compile
endef

define Package/open-dfp-dsa
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=open-dfp DSA boot glue (PON bring-up)
  DEPENDS:=+open-dfp-omcid +open-dfp-onu +open-dfp-onu-mnl +odi-nv +ubus +netifd
  PKGARCH:=all
endef

define Package/open-dfp-dsa/description
  The DSA-specific boot glue that the open-dfp userland does not ship:
  dsa-vlan-mode maps the odi VLAN_* settings onto the DSA bridge (PVID + the
  bridge self entry; never a br0.VID upper), dsa-serial writes the
  LuCI-configured identity for omcid, and dsa-pon-boot waits for the PON
  device, the pon netdev and the omcid ubus object, then runs ifup pon so the
  driver's port_enable starts GPON activation. There are no /proc/odi_init
  verbs. The package does not write the odi-oss watchdog's userland_ok; the
  trial guard is a separate step. dsa-bootlog keeps a capped copy of the
  trial boot (cmdline, mtd, dmesg, links, trial/PON state) in /var/config
  (the shared config jffs2; /overlay is the fallback) so the evidence
  survives the automatic reset to slot 0.
endef

define Package/open-dfp-dsa/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/usr/sbin/dsa-pon-boot $(1)/usr/sbin/dsa-pon-boot
	$(INSTALL_BIN) ./files/etc/init.d/dsa-pon-boot $(1)/etc/init.d/dsa-pon-boot
	$(INSTALL_BIN) ./files/usr/sbin/dsa-vlan-mode $(1)/usr/sbin/dsa-vlan-mode
	$(INSTALL_BIN) ./files/etc/init.d/dsa-vlan-mode $(1)/etc/init.d/dsa-vlan-mode
	$(INSTALL_BIN) ./files/usr/sbin/dsa-serial $(1)/usr/sbin/dsa-serial
	$(INSTALL_BIN) ./files/etc/init.d/dsa-serial $(1)/etc/init.d/dsa-serial
	$(INSTALL_BIN) ./files/usr/sbin/dsa-trial $(1)/usr/sbin/dsa-trial
	$(INSTALL_BIN) ./files/usr/sbin/dsa-wdt $(1)/usr/sbin/dsa-wdt
	$(INSTALL_BIN) ./files/usr/sbin/dsa-bootlog $(1)/usr/sbin/dsa-bootlog
	$(INSTALL_BIN) ./files/etc/init.d/dsa-bootlog $(1)/etc/init.d/dsa-bootlog
	$(INSTALL_BIN) ./files/etc/init.d/dsa-bootlog-late $(1)/etc/init.d/dsa-bootlog-late
	$(INSTALL_BIN) ./files/etc/init.d/dsa-trial $(1)/etc/init.d/dsa-trial
endef

$(eval $(call BuildPackage,open-dfp-dsa))
