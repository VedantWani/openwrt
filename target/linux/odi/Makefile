# SPDX-License-Identifier: GPL-2.0-only
include $(TOPDIR)/rules.mk

ARCH:=mips
BOARD:=odi
BOARDNAME:=ODI RTL9602C (DFP-34X-2C2)
DEVICE_TYPE:=basic
FEATURES:=squashfs
# rtl9602c: odi-oss kernel (default). rtl9602c-dsa: open-dfp DSA stage-1 kernel.
SUBTARGETS:=rtl9602c rtl9602c-dsa
KERNEL_PATCHVER:=6.18

define Target/Description
	OpenWrt for the ODI DFP-34X-2C2 GPON SFP (Realtek RTL9602C / Lexra RLX5281)
endef

include $(INCLUDE_DIR)/target.mk

DEFAULT_PACKAGES += \
	mtd-utils \
	luci-base \
	luci-mod-admin-full \
	luci-theme-bootstrap \
	uhttpd \
	uhttpd-mod-ubus \
	odi-config \
	$(if $(or $(ODI_DSA),$(filter rtl9602c-dsa,$(SUBTARGET))),-odi-tools,odi-tools) \
	luci-app-odi \
	-procd-ujail \
	-procd-seccomp

$(eval $(call BuildTarget))
