# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=odi-tools
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

# The odi-oss tree cloned by scripts/prepare.sh, as a sibling of the OpenWrt
# tree. Everything here is compiled from that source; the binaries are
# freestanding (no libc) and use the same MIPS-I runtime as odi-oss.
ODI_SRC ?= $(TOPDIR)/../odi-oss

define Package/odi-tools
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=odi-oss OMCI daemon and GPON tools
  DEPENDS:=+odi-config +busybox
endef

define Package/odi-tools/description
  The odi-oss OMCI stack for the OpenWrt port: omcid (OMCI responder),
  omcli, diag and nv, the three register-replay firmware blobs the odi
  kernel drivers load at boot, and the procd boot sequence that initialises
  the switch/GPON and starts omcid.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)/firmware
	test -f $(ODI_SRC)/src/omci/respond/Makefile || \
		{ echo "odi-tools: no odi-oss source at $(ODI_SRC); run scripts/prepare.sh first" >&2; false; }
endef

define Build/Compile
	$(MAKE) -C $(ODI_SRC)/src/omci/respond IN_CONTAINER=1 CROSS=$(TARGET_CROSS) build/omcid
	$(MAKE) -C $(ODI_SRC)/src/omci/cli IN_CONTAINER=1 CROSS=$(TARGET_CROSS) build/omcli
	$(MAKE) -C $(ODI_SRC)/src/diag IN_CONTAINER=1 CROSS=$(TARGET_CROSS) build/diag
	$(MAKE) -C $(ODI_SRC)/src/nv IN_CONTAINER=1 CROSS=$(TARGET_CROSS) build/nv
	python3 $(ODI_SRC)/tools/regtrace/replayblob.py build \
		$(ODI_SRC)/tools/regtrace/tables/sdkinit.txt - \
		> $(PKG_BUILD_DIR)/firmware/sdkinit.bin
	python3 $(ODI_SRC)/tools/regtrace/replayblob.py build \
		$(ODI_SRC)/tools/regtrace/tables/modload.txt - \
		> $(PKG_BUILD_DIR)/firmware/modload.bin
	python3 $(ODI_SRC)/tools/regtrace/replayblob.py build \
		$(ODI_SRC)/tools/regtrace/tables/gpon_init.txt - \
		> $(PKG_BUILD_DIR)/firmware/gpon_init.bin
endef

define Package/odi-tools/install
	$(INSTALL_DIR) $(1)/bin $(1)/sbin
	$(INSTALL_DIR) $(1)/lib/firmware/odi
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_DIR) $(1)/etc/scripts
	$(INSTALL_BIN) $(ODI_SRC)/src/omci/respond/build/omcid $(1)/bin/omcid
	$(INSTALL_BIN) $(ODI_SRC)/src/omci/cli/build/omcli $(1)/bin/omcli
	$(INSTALL_BIN) $(ODI_SRC)/src/diag/build/diag $(1)/bin/diag
	$(INSTALL_BIN) $(ODI_SRC)/src/nv/build/nv $(1)/bin/nv
	ln -sf omcli $(1)/bin/omcicli
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/firmware/sdkinit.bin $(1)/lib/firmware/odi/sdkinit.bin
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/firmware/modload.bin $(1)/lib/firmware/odi/modload.bin
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/firmware/gpon_init.bin $(1)/lib/firmware/odi/gpon_init.bin
	$(INSTALL_BIN) ./files/etc/init.d/omcid $(1)/etc/init.d/omcid
	$(INSTALL_BIN) ./files/etc/init.d/odi-pon $(1)/etc/init.d/odi-pon
	$(INSTALL_BIN) ./files/usr/sbin/odi-pon-boot $(1)/usr/sbin/odi-pon-boot
	$(INSTALL_BIN) ./files/usr/sbin/odi-omcid-start $(1)/usr/sbin/odi-omcid-start
	$(INSTALL_BIN) ./files/etc/scripts/slot-state.sh $(1)/etc/scripts/slot-state.sh
	$(INSTALL_BIN) ./files/etc/scripts/trial-guard.sh $(1)/etc/scripts/trial-guard.sh
	$(INSTALL_BIN) ./files/etc/scripts/fwu.sh $(1)/etc/scripts/fwu.sh
	$(INSTALL_BIN) ./files/etc/init.d/odi-trial $(1)/etc/init.d/odi-trial
endef

define Package/odi-tools/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/odi-pon enable
# odi-pon starts omcid after the switch/GPON verbs; omcid's own boot() is a
# no-op, so the S95 link the image build creates cannot start it early.
/etc/init.d/omcid disable 2>/dev/null || true
exit 0
endef

# The DSA image excludes odi-tools (odi-oss omcid/omcli) but still needs the
# `nv` environment tool for the loader/trial keys. Keep it a separate package
# so the DSA image can select it without pulling odi-tools.
define Package/odi-nv
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=ODI nv environment tool
  DEPENDS:=+busybox
  CONFLICTS:=odi-tools
endef

define Package/odi-nv/description
  The odi-oss `nv` tool, which reads and writes the boot loader environment
  (sw_commit, sw_active, sw_tryactive, PON_MODE) through the same interface the
  vendor fwu.sh and the DSA trial scripts use. No odi-oss daemon is included.
endef

define Package/odi-nv/install
	$(INSTALL_DIR) $(1)/bin
	$(INSTALL_BIN) $(ODI_SRC)/src/nv/build/nv $(1)/bin/nv
endef

$(eval $(call BuildPackage,odi-tools))
$(eval $(call BuildPackage,odi-nv))
