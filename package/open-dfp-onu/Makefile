# SPDX-License-Identifier: GPL-2.0-only
include $(TOPDIR)/rules.mk

PKG_NAME:=open-dfp-onu
PKG_VERSION:=0~7a12bb0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only

ODFP_SRC ?= /tmp/opencode/open-dfp-port

PKG_BUILD_DIR := $(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)
PKG_BUILD_DEPENDS:=open-dfp-uapi

include $(INCLUDE_DIR)/package.mk

# Built without libmnl: ponid onu-config onu-update onu-apply onu-svc onu-act
# onu-call onu-drop. The libmnl programs (pon, onu-nl, onu-fw) are in
# open-dfp-onu-mnl, built only when libmnl is in the staging sysroot.
ONU_BASE_BINS := ponid onu-config onu-update onu-apply onu-svc onu-act onu-call onu-drop
ONU_MNL_BINS  := pon onu-nl onu-fw

define Package/open-dfp-onu
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=open-dfp ONU utilities (onu-apply, onu-config, onu-update, ...)
  DEPENDS:=+libubus +libubox +zlib
endef

define Package/open-dfp-onu/description
  The stick's small programs: onu-apply (data path from /run/onu.conf),
  onu-config (/config/open-dfp-34x-2c.conf store and passwords), onu-update
  (signed firmware into the k/r slots), onu-act and onu-call (ubus methods
  for LuCI, ADR 0011), onu-svc (procd services), onu-drop, ponid. Scripts
  under /usr/lib/onu/. No daemon is started by this package; onu-apply
  start is run by dsa-pon-boot.
endef

define Package/open-dfp-onu-mnl
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=open-dfp pon, onu-nl and onu-fw (need libmnl)
  DEPENDS:=+open-dfp-onu +libmnl
endef

define Package/open-dfp-onu-mnl/description
  pon (GEM links and T-CONT over generic netlink), onu-nl (tc and devlink)
  and onu-fw (nf_tables defaults and flower ACL). Built only if libmnl is
  already in $(STAGING_DIR): run package/libs/libmnl/compile first.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	git -C $(ODFP_SRC) archive HEAD onu-utils | tar -x -C $(PKG_BUILD_DIR)
endef

define Build/Compile
	$(MAKE) -C $(PKG_BUILD_DIR)/onu-utils BUILD=build-target \
		CC="$(TARGET_CC)" \
		CPPFLAGS="$(TARGET_CPPFLAGS) -I$(STAGING_DIR)/usr/include/open-dfp" \
		CFLAGS="$(TARGET_CFLAGS)" \
		LDFLAGS="$(TARGET_LDFLAGS)" \
		$(addprefix build-target/,$(ONU_BASE_BINS))
	if [ -e $(STAGING_DIR)/usr/lib/libmnl.so ]; then \
		$(MAKE) -C $(PKG_BUILD_DIR)/onu-utils BUILD=build-target \
			CC="$(TARGET_CC)" \
			CPPFLAGS="$(TARGET_CPPFLAGS) -I$(STAGING_DIR)/usr/include/open-dfp" \
			CFLAGS="$(TARGET_CFLAGS)" \
			LDFLAGS="$(TARGET_LDFLAGS)" \
			$(addprefix build-target/,$(ONU_MNL_BINS)); \
	else \
		echo "open-dfp-onu: libmnl not staged; pon/onu-nl/onu-fw not built (open-dfp-onu-mnl unavailable)" >&2; \
	fi
endef

define Package/open-dfp-onu/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/usr/lib/onu
	for b in $(ONU_BASE_BINS); do \
		$(INSTALL_BIN) $(PKG_BUILD_DIR)/onu-utils/build-target/$$$$b $(1)/usr/sbin/$$$$b || exit 1; \
	done
	for s in $(PKG_BUILD_DIR)/onu-utils/scripts/*; do \
		$(INSTALL_BIN) "$$$$s" $(1)/usr/lib/onu/ || exit 1; \
	done
endef

define Package/open-dfp-onu-mnl/install
	$(INSTALL_DIR) $(1)/usr/sbin
	for b in $(ONU_MNL_BINS); do \
		$(INSTALL_BIN) $(PKG_BUILD_DIR)/onu-utils/build-target/$$$$b $(1)/usr/sbin/$$$$b || exit 1; \
	done
endef

$(eval $(call BuildPackage,open-dfp-onu))
$(eval $(call BuildPackage,open-dfp-onu-mnl))
