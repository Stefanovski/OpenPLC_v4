#pragma once
#include <stdint.h>
bool fram_read(uint8_t* output, uint16_t address, uint16_t size);
bool fram_write(uint8_t* input, uint16_t address, uint16_t size);
