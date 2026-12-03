// Host-only proof using unchanged M7 storage sources. No device interface.
#include <windows.h>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include "CPlcStorage.h"

uint32_t uiTestTick = 0;
lfs_t qspilfs;
static uint8_t fram[8192], checkpoint[8192];
static unsigned reads = 0, writes = 0, bound = 0, unbound = 0;
static bool originalLayout = false;
static unsigned emptyLayoutEntries = 0;
static uint16_t* value = reinterpret_cast<uint16_t*>(0x24060000U);
bool fram_read(uint8_t* output, uint16_t address, uint16_t size) {
    ++reads; assert(address + size <= sizeof(fram));
    memcpy(output, fram + address, size); return true;
}
bool fram_write(uint8_t* input, uint16_t address, uint16_t size) {
    ++writes; assert(address >= 0x1A00 && address + size <= 0x1FE0);
    memcpy(fram + address, input, size); return true;
}
extern "C" uint32_t lfs_crc(uint32_t crc, const void* input, size_t size) {
    const uint8_t* bytes = static_cast<const uint8_t*>(input);
    while (size--) { crc ^= *bytes++; for (int i=0;i<8;++i) crc=(crc>>1)^((crc&1)?0xEDB88320U:0); }
    return crc;
}
static void Bind(const plc_storage_host_t* host) {
    if (host) { ++bound; assert(host->version == PLC_STORAGE_VERSION); }
    else ++unbound;
}
static int32_t Variable(uint32_t index, plc_retain_variable_t* output) {
    if (!originalLayout) {
        if (index >= emptyLayoutEntries) return 0;
        *output = {nullptr, nullptr, value, 0}; // NON_RETAIN entries have size zero.
        return 1;
    }
    if (index) return 0;
    *output = {reinterpret_cast<const char*>(0x081C2000U), reinterpret_cast<const char*>(0x081C2100U), value, 2};
    return 1;
}
static void* Map(uintptr_t address) {
    void* memory = VirtualAlloc(reinterpret_cast<void*>(address), 65536, MEM_RESERVE|MEM_COMMIT, PAGE_EXECUTE_READWRITE);
    assert(memory == reinterpret_cast<void*>(address));
    return memory;
}
static void Jump(uintptr_t address, uintptr_t target) {
    // x64 trampoline at the valid PLC address. Retains the production range checks.
    uint8_t code[] = {0x48,0xb8,0,0,0,0,0,0,0,0,0xff,0xe0};
    memcpy(code+2,&target,8); memcpy(reinterpret_cast<void*>(address),code,sizeof(code));
    assert(FlushInstructionCache(GetCurrentProcess(),reinterpret_cast<void*>(address),sizeof(code)));
}
static void EmptyCycles() {
    originalLayout = false;
    memcpy(checkpoint,fram,sizeof(fram));
    const auto oldReads=reads, oldWrites=writes;
    for (int i=0;i<20;++i) {
        emptyLayoutEntries = (i%2) ? 2 : 0;
        assert(oPlcStorage.Start());
        assert(oPlcStorage.RetainStatus() == PLC_STORAGE_OK);
        for (int j=0;j<20;++j) { *value=static_cast<uint16_t>(i*20+j); oPlcStorage.Capture(); uiTestTick+=101; oPlcStorage.AsyncHandler(); }
        oPlcStorage.Stop();
        assert(reads==oldReads && writes==oldWrites);
        assert(!memcmp(fram,checkpoint,sizeof(fram)));
    }
}
int main() {
    static_assert(sizeof(void*)==8,"x64 host harness required");
    void* code=Map(0x081C0000U), *data=Map(0x24060000U);
    Jump(0x081C1001U,reinterpret_cast<uintptr_t>(&Bind));
    Jump(0x081C1101U,reinterpret_cast<uintptr_t>(&Variable));
    strcpy(reinterpret_cast<char*>(0x081C2000U),"CONFIG0.ORIGINAL");
    strcpy(reinterpret_cast<char*>(0x081C2100U),"UINT");
    auto* abi=reinterpret_cast<plc_storage_interface_t*>(PLC_STORAGE_ADDRESS);
    *abi={PLC_STORAGE_MAGIC,PLC_STORAGE_VERSION,sizeof(*abi),
        reinterpret_cast<decltype(abi->bind)>(0x081C1001U),reinterpret_cast<decltype(abi->variable)>(0x081C1101U)};
    oPlcStorage.Initialize();
    for (unsigned i=0;i<sizeof(fram);++i) fram[i]=static_cast<uint8_t>((i*37)^0x5a);
    EmptyCycles(); // Empty layout never reads or writes even unrecognized old records.
    originalLayout=true; *value=12345;
    assert(oPlcStorage.Start());
    *value=24680; oPlcStorage.Capture(); oPlcStorage.Stop();
    assert(writes>0); // Original program legitimately commits its final checkpoint.
    EmptyCycles();
    const auto beforeRestoreWrites=writes;
    originalLayout=true; *value=0;
    assert(oPlcStorage.Start()); assert(*value==24680);
    oPlcStorage.Stop();
    assert(writes==beforeRestoreWrites && !memcmp(fram,checkpoint,sizeof(fram)));
    assert(bound==42 && unbound==42);
    assert(VirtualFree(code,0,MEM_RELEASE)); assert(VirtualFree(data,0,MEM_RELEASE));
    puts("PASS: 40 empty-layout lifecycles, 800 captures, zero FRAM access; original value 24680 restored, all 8192 simulated FRAM bytes preserved");
}
