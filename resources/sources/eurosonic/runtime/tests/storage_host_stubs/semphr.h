#pragma once
#include "FreeRTOS.h"
static inline SemaphoreHandle_t xSemaphoreCreateMutexStatic(StaticSemaphore_t* storage)
{ storage->held = 0; return storage; }
static inline int xSemaphoreTake(SemaphoreHandle_t mutex, TickType_t timeout)
{
    assert(mutex);
    if (mutex->held) { assert(timeout == 0); return pdFALSE; }
    mutex->held = 1;
    return pdTRUE;
}
static inline int xSemaphoreGive(SemaphoreHandle_t mutex)
{ assert(mutex && mutex->held); mutex->held = 0; return pdTRUE; }
