#include "../plc_debug_runtime.h"
#include <assert.h>
#include <float.h>
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

static uint8_t sample[8];
static uint16_t sample_type, sample_size;
static unsigned halts, checked, failures;
static plc_debug_result_t read_result = PLC_DEBUG_RESULT_OK;
static uint8_t short_read;

static uint8_t resume(void *context)
{
    (void)context;
    ++halts;
    assert(plc_debug_interface_v1.continue_execution() == PLC_DEBUG_RESULT_OK);
    return 1;
}

plc_debug_result_t plc_debug_variable_read(uint32_t id, uint16_t type, void *value,
                                          uint16_t capacity, uint16_t *actual_size, uint8_t *forced)
{
    if (read_result != PLC_DEBUG_RESULT_OK) return read_result;
    if (id != 7) return PLC_DEBUG_RESULT_NOT_FOUND;
    if (type != sample_type) return PLC_DEBUG_RESULT_TYPE_MISMATCH;
    if (capacity < sample_size) return PLC_DEBUG_RESULT_SIZE_MISMATCH;
    memcpy(value, sample, sample_size);
    if (actual_size) *actual_size = sample_size - short_read;
    if (forced) *forced = 0;
    return PLC_DEBUG_RESULT_OK;
}

static void check(uint16_t type, const void *left, const void *right, uint8_t size,
                  uint8_t operation, int expected, const char *label)
{
    plc_debug_breakpoint_t bp = {0};
    bp.statement_id = 101;
    bp.condition_variable_id = 7;
    bp.condition_type = type;
    bp.flags = PLC_DEBUG_BREAKPOINT_CONDITION;
    bp.condition_operator = operation;
    bp.condition_size = size;
    memcpy(bp.condition_value, right, size);
    sample_type = type;
    sample_size = size;
    memcpy(sample, left, size);
    plc_debug_interface_v1.clear_breakpoints();
    assert(plc_debug_interface_v1.set_breakpoint_ex(&bp) == PLC_DEBUG_RESULT_OK);
    unsigned before = halts;
    plc_debug_point(101, 1, PLC_DEBUG_INSTANCE_NONE);
    unsigned observed = halts - before;
    ++checked;
    if (observed != (unsigned)expected) {
        ++failures;
        printf("MISMATCH %s type=%u operator=%u expected=%d observed=%u left=", label, type, operation, expected, observed);
        for (unsigned n = 0; n < size; ++n) printf("%02x", ((const uint8_t *)left)[n]);
        printf(" right=");
        for (unsigned n = 0; n < size; ++n) printf("%02x", ((const uint8_t *)right)[n]);
        putchar('\n');
    }
}

/* Independent direct C comparisons: no ordered-three-way normalization, no
 * conversion of integer operands to floating point, no runtime helper reuse. */
#define COMPARE_SIX(code, left, right, label) do { \
    check(code, &(left), &(right), sizeof(left), PLC_DEBUG_CONDITION_EQUAL, (left) == (right), label); \
    check(code, &(left), &(right), sizeof(left), PLC_DEBUG_CONDITION_NOT_EQUAL, (left) != (right), label); \
    check(code, &(left), &(right), sizeof(left), PLC_DEBUG_CONDITION_GREATER, (left) > (right), label); \
    check(code, &(left), &(right), sizeof(left), PLC_DEBUG_CONDITION_GREATER_OR_EQUAL, (left) >= (right), label); \
    check(code, &(left), &(right), sizeof(left), PLC_DEBUG_CONDITION_LESS, (left) < (right), label); \
    check(code, &(left), &(right), sizeof(left), PLC_DEBUG_CONDITION_LESS_OR_EQUAL, (left) <= (right), label); \
} while (0)

#define INTEGER_GRID(code, type, ...) do { \
    const type values[] = {__VA_ARGS__}; \
    for (unsigned a = 0; a < sizeof(values) / sizeof(values[0]); ++a) \
        for (unsigned b = 0; b < sizeof(values) / sizeof(values[0]); ++b) \
            COMPARE_SIX(code, values[a], values[b], #type); \
} while (0)

static void guards(void)
{
    const uint32_t value = 1;
    const uint16_t unsupported[] = {PLC_DEBUG_VARIABLE_TIME, PLC_DEBUG_VARIABLE_DATE,
        PLC_DEBUG_VARIABLE_TIME_OF_DAY, PLC_DEBUG_VARIABLE_DATE_AND_TIME,
        PLC_DEBUG_VARIABLE_STRING, UINT16_MAX};
    for (unsigned i = 0; i < sizeof(unsupported) / sizeof(unsupported[0]); ++i)
        for (uint8_t op = PLC_DEBUG_CONDITION_EQUAL; op <= PLC_DEBUG_CONDITION_LESS_OR_EQUAL; ++op)
            check(unsupported[i], &value, &value, sizeof(value), op, 0, "unsupported");
    for (uint8_t op = PLC_DEBUG_CONDITION_EQUAL; op <= PLC_DEBUG_CONDITION_LESS_OR_EQUAL; ++op) {
        read_result = PLC_DEBUG_RESULT_NOT_FOUND;
        check(PLC_DEBUG_VARIABLE_UDINT, &value, &value, sizeof(value), op, 0, "read failure");
        read_result = PLC_DEBUG_RESULT_OK;
        short_read = 1;
        check(PLC_DEBUG_VARIABLE_UDINT, &value, &value, sizeof(value), op, 0, "short read");
        short_read = 0;
    }
}

static void integers(void)
{
    INTEGER_GRID(PLC_DEBUG_VARIABLE_BOOL, uint8_t, 0, 1);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_SINT, int8_t, INT8_MIN, -1, 0, 1, INT8_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_USINT, uint8_t, 0, 1, 127, 128, UINT8_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_INT, int16_t, INT16_MIN, -1, 0, 1, INT16_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_UINT, uint16_t, 0, 1, 32767, 32768, UINT16_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_DINT, int32_t, INT32_MIN, -1, 0, 1, INT32_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_UDINT, uint32_t, 0, 1, INT32_MAX, UINT32_C(2147483648), UINT32_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_LINT, int64_t, INT64_MIN, -1, 0, 1, INT64_C(9007199254740992), INT64_C(9007199254740993), INT64_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_ULINT, uint64_t, 0, 1, UINT64_C(9007199254740992), UINT64_C(9007199254740993), UINT64_C(9223372036854775808), UINT64_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_BYTE, uint8_t, 0, 1, 127, 128, UINT8_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_WORD, uint16_t, 0, 1, 32767, 32768, UINT16_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_DWORD, uint32_t, 0, 1, INT32_MAX, UINT32_C(2147483648), UINT32_MAX);
    INTEGER_GRID(PLC_DEBUG_VARIABLE_LWORD, uint64_t, 0, 1, UINT64_C(9007199254740992), UINT64_C(9007199254740993), UINT64_C(9223372036854775808), UINT64_MAX);
}

#define FLOAT_GRID(code, type, bits_type, nan_bits, maximum, minimum, tiny, epsilon) do { \
    type values[] = {-INFINITY, -(maximum), -1.75, -1.0, -(minimum), -(tiny), \
                     -0.0, 0.0, tiny, minimum, 1.0, 1.0 + (epsilon), 1.75, maximum, \
                     INFINITY, NAN, -NAN, 0.0}; \
    const bits_type payload = nan_bits; \
    _Static_assert(sizeof(payload) == sizeof(type), "NaN payload size"); \
    memcpy(&values[17], &payload, sizeof(payload)); \
    for (unsigned a = 0; a < sizeof(values) / sizeof(values[0]); ++a) \
        for (unsigned b = 0; b < sizeof(values) / sizeof(values[0]); ++b) \
            COMPARE_SIX(code, values[a], values[b], #type); \
} while (0)

int main(int argc, char **argv)
{
    assert(argc == 2);
    plc_debug_platform_t platform = {resume, 0, 0};
    plc_debug_interface_v1.bind_platform(&platform);
    if (!strcmp(argv[1], "integer")) integers();
    else if (!strcmp(argv[1], "guards")) guards();
    else {
        assert(!strcmp(argv[1], "floating"));
        FLOAT_GRID(PLC_DEBUG_VARIABLE_REAL, float, uint32_t, UINT32_C(0x7fc00123),
                   FLT_MAX, FLT_MIN, FLT_TRUE_MIN, FLT_EPSILON);
        FLOAT_GRID(PLC_DEBUG_VARIABLE_LREAL, double, uint64_t, UINT64_C(0x7ff8000000000123),
                   DBL_MAX, DBL_MIN, DBL_TRUE_MIN, DBL_EPSILON);
    }
    printf("RESULT mode=%s comparisons=%u failures=%u halts=%u\n", argv[1], checked, failures, halts);
    plc_debug_interface_v1.clear_breakpoints();
    plc_debug_interface_v1.bind_platform(0);
    return failures ? 1 : 0;
}
