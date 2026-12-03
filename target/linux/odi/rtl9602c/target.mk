BOARDNAME:=ODI DFP-34X-2C2 (RTL9602C)
CPU_TYPE:=r3000

# The RLX5281 is R3000-class. mips2 still emits tlt/teq/ll/sc forms the core
# traps on in userland (busybox SIGILL); use mips1 for everything. These flags
# reach CFLAGS_FOR_TARGET (libgcc) and musl's CFLAGS through
# CONFIG_TARGET_OPTIMIZATION.
CPU_CFLAGS_r3000:= -march=mips1 -mdivide-breaks

FEATURES+=squashfs
