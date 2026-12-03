BOARDNAME:=ODI DFP-34X-2C2 (RTL9602C, open-dfp DSA stage 1)
CPU_TYPE:=r3000

# RTL9602C open-dfp DSA kernel. Same CPU flags as the odi-oss subtarget.
CPU_CFLAGS_r3000:= -march=mips1 -mdivide-breaks

FEATURES+=squashfs

# This subtarget builds the open-dfp series only, not the odi-oss patch
# (rtl9602c/patches-6.18 is target-level and is not used here). It sits
# after the OpenWrt generic patches, which apply first.
PATCH_DIR := $(PLATFORM_SUBDIR)/patches-$(KERNEL_PATCHVER)
