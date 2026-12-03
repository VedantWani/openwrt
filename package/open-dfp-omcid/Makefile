# SPDX-License-Identifier: GPL-2.0-only
include $(TOPDIR)/rules.mk

PKG_NAME:=open-dfp-omcid
PKG_VERSION:=0~7a12bb0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only

# open-dfp checkout (sibling of this tree, or override ODFP_SRC). Only the
# committed HEAD is used (git archive), never the sparse worktree.
ODFP_SRC ?= /tmp/opencode/open-dfp-port

PKG_BUILD_DIR := $(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)
PKG_BUILD_DEPENDS:=open-dfp-uapi

include $(INCLUDE_DIR)/package.mk

define Package/open-dfp-omcid
  SECTION:=net
  CATEGORY:=Network
  TITLE:=open-dfp omcid (OMCI responder) with omcitap and omcivlan
  DEPENDS:=+libubus +libubox
  # The same omcid path and init name as odi-oss (odi-tools). Never both.
  CONFLICTS:=odi-tools
endef

define Package/open-dfp-omcid/description
  omcid answers the OLT on /dev/pon0omci0 and serves ubus object "omcid"
  (UBUS=1). It programs GEM bridges, VLANs and flower rules through the pon
  generic netlink family and rtnetlink. omcitap and omcivlan are its
  control clients (/run/omcid/ctl). Not the odi-oss omcid: the ABI differs.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	git -C $(ODFP_SRC) archive HEAD omcid | tar -x -C $(PKG_BUILD_DIR)
endef

define Build/Compile
	$(MAKE) -C $(PKG_BUILD_DIR)/omcid BOARD=1 UBUS=1 BUILD=build-board \
		CROSS_COMPILE=$(TARGET_CROSS) \
		CPPFLAGS="$(TARGET_CPPFLAGS) -I$(STAGING_DIR)/usr/include/open-dfp" \
		CFLAGS="$(TARGET_CFLAGS)" \
		LDFLAGS="$(TARGET_LDFLAGS)" \
		board
endef

define Package/open-dfp-omcid/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/usr/bin $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/omcid/build-board/board/omcid $(1)/usr/sbin/omcid
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/omcid/build-board/board/omcitap $(1)/usr/bin/omcitap
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/omcid/build-board/board/omcivlan $(1)/usr/bin/omcivlan
	$(INSTALL_BIN) ./files/etc/init.d/omcid $(1)/etc/init.d/omcid
endef

$(eval $(call BuildPackage,open-dfp-omcid))
