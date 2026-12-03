# SPDX-License-Identifier: GPL-2.0-or-later
include $(TOPDIR)/rules.mk

PKG_NAME:=open-dfp-uapi
PKG_VERSION:=6.18.64
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only

# The imported DSA kernel tree (import-open-dfp.sh, patches 0001-0006). Its
# include/uapi carries linux/pon.h and the IFLA_GEM_* attributes of
# linux/if_link.h. The unpatched odi kernel-src and the toolchain's linux
# headers have neither. Override DSA_KERNEL for another checkout.
DSA_KERNEL ?= /tmp/opencode/dsa-kernel
ODFP_UAPI_DIR := $(DSA_KERNEL)/include/uapi

include $(INCLUDE_DIR)/package.mk

define Package/open-dfp-uapi
  SECTION:=libs
  CATEGORY:=Libraries
  TITLE:=open-dfp kernel UAPI headers (linux/pon.h, IFLA_GEM) - build only
  PKGARCH:=all
endef

define Package/open-dfp-uapi/description
  Build-only package. Installs pon.h and if_link.h from the imported DSA
  kernel into $(STAGING_DIR)/usr/include/open-dfp/linux/, a private
  directory that the open-dfp userland puts first with -I. The target
  sysroot's linux/if_link.h is left alone: it is the base kernel's and has
  no IFLA_GEM_*. Nothing is installed on the target.
endef

define Build/Compile
endef

define Build/InstallDev
	test -f $(ODFP_UAPI_DIR)/linux/pon.h && test -f $(ODFP_UAPI_DIR)/linux/if_link.h || \
		{ echo "open-dfp-uapi: no pon.h/if_link.h under $(ODFP_UAPI_DIR); set DSA_KERNEL" >&2; false; }
	$(INSTALL_DIR) $(STAGING_DIR)/usr/include/open-dfp/linux
	$(CP) $(ODFP_UAPI_DIR)/linux/pon.h $(ODFP_UAPI_DIR)/linux/if_link.h \
		$(STAGING_DIR)/usr/include/open-dfp/linux/
endef

define Package/open-dfp-uapi/install
	$(INSTALL_DIR) $(1)
endef

$(eval $(call BuildPackage,open-dfp-uapi))
