// Test-only, bounded access through the already installed firmware's FRAM driver.
// Function addresses are supplied only after an exact ELF/BIN/flash comparison.
#include <stdint.h>
#include <string.h>
typedef uint16_t (*RetainTransfer)(uint8_t*, uint16_t, uint16_t);
static uint32_t retain_transfer(uint32_t operation, uint32_t offset, uint32_t length,
                                uint32_t guard, uint8_t* data,
                                RetainTransfer read, RetainTransfer write)
{
    if (!data || !read || !write || !length || length > 64 || offset >= 0x5E0 ||
        length > 0x5E0 - offset) return 1;
    if (operation != 1 && operation != 2) return 2;
    if (operation == 2 && guard != 0x52535452) return 3;
    const uint16_t address = (uint16_t)(0x1A00 + offset);
    if (operation == 1) return read(data, address, (uint16_t)length) ? 0 : 4;
    if (!write(data, address, (uint16_t)length)) return 5;
    uint8_t verify[64];
    return read(verify, address, (uint16_t)length) && !memcmp(data, verify, length) ? 0 : 6;
}
