#include "gen2-retain-bridge.h"
#include <assert.h>
#include <stdio.h>
#include <initializer_list>
static uint8_t memory[8192];
static unsigned reads, writes;
static bool readFail, writeFail, corrupt;
static uint16_t read(uint8_t* data, uint16_t address, uint16_t size) {
    assert(address >= 0x1A00 && address + size <= 0x1FE0); ++reads;
    if (readFail) return 0;
    memcpy(data, memory + address, size); if (corrupt) data[0] ^= 1; return 1;
}
static uint16_t write(uint8_t* data, uint16_t address, uint16_t size) {
    assert(address >= 0x1A00 && address + size <= 0x1FE0); ++writes;
    if (writeFail) return 0;
    memcpy(memory + address, data, size); return 1;
}
int main() {
    uint8_t data[64]; memset(memory, 0xA5, sizeof(memory)); memset(data, 0x73, sizeof(data));
    for (uint32_t offset : {0x5E0U, 0xFFFFFFFFU})
        assert(retain_transfer(2, offset, 1, 0x52535452, data, read, write) == 1);
    for (uint32_t size : {0U, 65U, 0xFFFFFFFFU})
        assert(retain_transfer(2, 0, size, 0x52535452, data, read, write) == 1);
    assert(retain_transfer(2, 0x5DF, 2, 0x52535452, data, read, write) == 1);
    assert(retain_transfer(3, 0, 1, 0, data, read, write) == 2);
    assert(retain_transfer(2, 0, 1, 0, data, read, write) == 3);
    assert(!reads && !writes);
    assert(retain_transfer(2, 0, 64, 0x52535452, data, read, write) == 0);
    assert(retain_transfer(2, 0x5DF, 1, 0x52535452, data, read, write) == 0);
    assert(memory[0x19FF] == 0xA5 && memory[0x1FE0] == 0xA5);
    assert(retain_transfer(1, 0, 64, 0, data, read, write) == 0 && data[0] == 0x73);
    readFail = true; assert(retain_transfer(1, 0, 1, 0, data, read, write) == 4); readFail = false;
    writeFail = true; assert(retain_transfer(2, 0, 1, 0x52535452, data, read, write) == 5); writeFail = false;
    corrupt = true; assert(retain_transfer(2, 0, 1, 0x52535452, data, read, write) == 6);
    puts("RETAIN bridge: bounds, guard, roundtrip, transport failure and readback checks passed");
}
