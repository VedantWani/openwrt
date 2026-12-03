# SPDX-License-Identifier: GPL-2.0-only

# RTL9602C SFP ONU, odi-oss kernel (subtarget rtl9602c). The kernel has a
# built-in DTB, so no DTS is selected. Device/Default is inherited by
# image.mk; the fields below override it.

define Device/odi_dfp34x
  DEVICE_VENDOR := ODI
  DEVICE_MODEL := DFP-34X-2C2
  DEVICE_DTS :=
  DEVICE_PACKAGES := -firewall4 -odhcp6c -uboot-envtools -kmod-gpio-button-hotplug -ethtool
  KERNEL_LOADADDR := 0x80000000
  KERNEL_ENTRY := 0x80000000
  KERNEL := kernel-bin | lzma | uImage lzma
  KERNEL_INSTALL := 1
  FILESYSTEMS := squashfs
  IMAGES := rootfs.img
  IMAGE/rootfs.img := append-rootfs | pad-rootfs
  SUPPORTED_DEVICES := odi,dfp-34x-2c2
endef
TARGET_DEVICES += odi_dfp34x
