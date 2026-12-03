#pragma once
/* Sequential host fixture only; does not simulate RTOS scheduling. */
#include <assert.h>
#include <stdint.h>
typedef uint32_t TickType_t;
typedef struct { int held; } StaticSemaphore_t;
typedef StaticSemaphore_t* SemaphoreHandle_t;
#define pdTRUE 1
#define pdFALSE 0
#define portMAX_DELAY UINT32_MAX
#define pdMS_TO_TICKS(ms) (ms)
#define configASSERT(value) assert(value)
