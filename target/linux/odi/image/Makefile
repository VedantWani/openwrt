# SPDX-License-Identifier: GPL-2.0-only
include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/image.mk

KERNEL_LOADADDR := 0x80000000
KERNEL_ENTRY := 0x80000000

define Device/Default
  PROFILES := Default
  DEVICE_VENDOR := ODI
  DEVICE_MODEL := DFP-34X-2C2
  KERNEL := kernel-bin | lzma | uImage lzma
  KERNEL_INSTALL := 1
  FILESYSTEMS := squashfs
  IMAGES := rootfs.img
  IMAGE/rootfs.img := append-rootfs | pad-rootfs
  SUPPORTED_DEVICES := odi,dfp-34x-2c2
endef

define Device/odi_dfp34x
  DEVICE_VENDOR := ODI
  DEVICE_MODEL := DFP-34X-2C2
  DEVICE_PACKAGES :=
endef
# odi-oss kernel only: the rtl9602c-dsa subtarget builds its own device below.
ifneq ($(SUBTARGET),rtl9602c-dsa)
TARGET_DEVICES += odi_dfp34x
endif

# DSA stage 1: device of the rtl9602c-dsa subtarget (open-dfp kernel, built by
# this target from target/linux/odi/rtl9602c-dsa). Nothing here adds mtdparts=
# or root=: the flash map comes from the DTB and the loader supplies root=.
# See openwrt-port/dsa-port/KERNEL-INTEGRATION.md.
ifeq ($(SUBTARGET),rtl9602c-dsa)

ODI_DSA_LOADADDR := 0x80100000
ODI_KERNEL_SLOT := 1359872

# Entry point of the built vmlinux. Empty before the kernel is built (DUMP),
# and then the uImage falls back to the load address; the check below
# rejects that case at image time.
ODI_DSA_ENTRY := $(shell $(TARGET_CROSS)readelf -h $(KDIR)/vmlinux 2>/dev/null | awk '/Entry point/{print $$4}')

# Checks the packaged uImage: load address 0x80100000 (header offset 16),
# entry equal to the vmlinux entry point (offset 20), and size within the
# 1328 KiB k0/k1 slot.
define Build/odi-dsa-check
	test "$$(dd if=$@ bs=1 skip=16 count=4 2>/dev/null | od -An -tx1 | tr -d ' \n')" = "80100000" || { echo "odi-dsa-check: uImage load address is not $(ODI_DSA_LOADADDR)" >&2; false; }
	test "$$(dd if=$@ bs=1 skip=20 count=4 2>/dev/null | od -An -tx1 | tr -d ' \n')" = "$$(printf '%08x' $$($(TARGET_CROSS)readelf -h $(KDIR)/vmlinux | awk '/Entry point/{print $$4}'))" || { echo "odi-dsa-check: uImage entry is not the vmlinux entry point" >&2; false; }
	test "$$(wc -c < $@)" -le $(ODI_KERNEL_SLOT) || { echo "odi-dsa-check: uImage exceeds the $(ODI_KERNEL_SLOT)-byte k0/k1 slot" >&2; false; }
endef

define Device/odi_dfp34x_dsa
  DEVICE_VENDOR := ODI
  DEVICE_MODEL := DFP-34X-2C2
  DEVICE_VARIANT := DSA
  DEVICE_PACKAGES :=
  KERNEL_LOADADDR := $(ODI_DSA_LOADADDR)
  KERNEL_ENTRY := $(ODI_DSA_ENTRY)
  KERNEL := kernel-bin | lzma | uImage lzma | odi-dsa-check
endef
TARGET_DEVICES += odi_dfp34x_dsa

endif

$(eval $(call BuildImage))
