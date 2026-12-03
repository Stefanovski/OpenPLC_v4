#pragma once
#include "FreeRTOS.h"
extern uint32_t uiTestTick;
static inline TickType_t xTaskGetTickCount(void) { return uiTestTick; }
