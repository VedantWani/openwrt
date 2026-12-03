ARCH:=mips
SUBTARGET:=rtl9602c
CPU_TYPE:=r3000
BOARD:=realtek
BOARDNAME:=Realtek RTL9602C (ODI DFP-34X-2C2)
DEVICE_TYPE:=basic
FEATURES+=squashfs
CPU_CFLAGS_r3000:= -march=mips1 -mdivide-breaks
PATCH_DIR := $(PLATFORM_SUBDIR)/patches-$(KERNEL_PATCHVER)
DEFAULT_PACKAGES += mtd-utils luci-base luci-mod-admin-full luci-theme-bootstrap uhttpd uhttpd-mod-ubus odi-config odi-tools luci-app-odi -procd-ujail -procd-seccomp
