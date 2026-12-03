/* Execute the production PLC file wrappers against an asynchronous host ABI.
 * No filesystem or device access. Assertions are based on plc_file.h and
 * plc_storage.h: one request per ticket, bounded copies, explicit errors.
 */
#include "plc_file.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

extern const plc_storage_interface_t plc_storage_interface;
extern int plc_storage_ready(void);
static plc_file_request_t submitted;
static plc_file_result_t completed;
static unsigned submits, polls;
static int32_t submit_status, poll_status;
static uint32_t last_ticket;

int32_t plc_storage_variable(uint32_t index, plc_retain_variable_t *variable)
{ (void)index; (void)variable; return 0; }
static int32_t submit(const plc_file_request_t *request, uint32_t *ticket)
{
    ++submits;
    submitted = *request;
    if (submit_status == PLC_STORAGE_OK) *ticket = 42;
    return submit_status;
}
static int32_t poll(uint32_t ticket, plc_file_result_t *result)
{
    ++polls;
    last_ticket = ticket;
    if (poll_status == PLC_STORAGE_OK) *result = completed;
    return poll_status;
}
static int32_t retain_status(void) { return PLC_STORAGE_LAYOUT_CHANGED; }
static plc_storage_host_t host = {PLC_STORAGE_VERSION, sizeof(host), submit, poll, retain_status};

static void reset(void)
{
    memset(&submitted, 0, sizeof(submitted));
    memset(&completed, 0, sizeof(completed));
    submits = polls = last_ticket = 0;
    submit_status = poll_status = PLC_STORAGE_OK;
    plc_storage_interface.bind(&host);
}

static void binding(void)
{
    plc_file_request_t request = {0};
    plc_file_result_t result;
    uint32_t ticket = 0;
    plc_storage_interface.bind(NULL);
    assert(!plc_storage_ready());
    assert(plc_file_submit(&request, &ticket) == PLC_STORAGE_UNAVAILABLE);
    assert(plc_file_poll(1, &result) == PLC_STORAGE_UNAVAILABLE);
    assert(plc_retain_status() == PLC_STORAGE_UNAVAILABLE);
    for (unsigned field = 0; field < 5; ++field) {
        plc_storage_host_t invalid = host;
        switch (field) {
        case 0: invalid.version++; break;
        case 1: invalid.size--; break;
        case 2: invalid.submit = NULL; break;
        case 3: invalid.poll = NULL; break;
        default: invalid.retain_status = NULL; break;
        }
        plc_storage_interface.bind(&invalid);
        assert(!plc_storage_ready());
        assert(plc_file_submit(&request, &ticket) == PLC_STORAGE_UNAVAILABLE);
    }
    plc_storage_interface.bind(&host);
    assert(plc_storage_ready());
    assert(plc_retain_status() == PLC_STORAGE_LAYOUT_CHANGED);
}

static void open_modes(void)
{
    for (int mode = PLC_OPEN_READ; mode <= PLC_OPEN_APPEND; ++mode) {
        reset();
        plc_file_t file = {0};
        assert(plc_file_open(&file, "/audit.dat", (plc_file_mode_t)mode) == PLC_STORAGE_BUSY);
        assert(submits == 1 && file.ticket == 42 && file.handle == 0);
        assert(submitted.operation == (unsigned)mode);
        assert(strcmp(submitted.path, "/audit.dat") == 0);
        poll_status = PLC_STORAGE_BUSY;
        for (int scan = 0; scan < 20; ++scan)
            assert(plc_file_open(&file, "/audit.dat", (plc_file_mode_t)mode) == PLC_STORAGE_BUSY);
        assert(submits == 1 && file.ticket == 42 && file.handle == 0);
        poll_status = PLC_STORAGE_OK;
        completed.result = 7;
        assert(plc_file_open(&file, "/audit.dat", (plc_file_mode_t)mode) == PLC_STORAGE_OK);
        assert(file.handle == 7 && file.ticket == 0 && file.operation == 0 && last_ticket == 42);
        assert(plc_file_open(&file, "/audit.dat", (plc_file_mode_t)mode) == PLC_STORAGE_ARGUMENT);
    }
}

static void input_guards(void)
{
    plc_file_t closed = {0}, open = {0, 0, 7};
    uint32_t count = 999;
    char buffer[PLC_FILE_BLOCK_SIZE + 1] = {0};
    assert(plc_file_open(NULL, "/a", PLC_OPEN_READ) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_open(&closed, NULL, PLC_OPEN_READ) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_open(&closed, "/a", (plc_file_mode_t)99) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_read(&closed, buffer, 1, &count) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_read(&open, NULL, 1, &count) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_read(&open, buffer, 1, NULL) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_read(&open, buffer, sizeof(buffer), &count) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_write(&closed, buffer, 1, &count) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_write(&open, NULL, 1, &count) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_write(&open, buffer, 1, NULL) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_write(&open, buffer, sizeof(buffer), &count) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_close(NULL) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_close(&closed) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_rename(&closed, NULL, "/b") == PLC_STORAGE_ARGUMENT);
    assert(plc_file_rename(&closed, "/a", NULL) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_delete(&closed, NULL) == PLC_STORAGE_ARGUMENT);
    assert(submits == 0 && count == 999);
}

static void paths(void)
{
    plc_file_t file = {0};
    char path[PLC_FILE_PATH_SIZE + 1];
    memset(path, 'x', sizeof(path));
    path[sizeof(path) - 1] = 0;
    assert(plc_file_open(&file, path, PLC_OPEN_READ) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_rename(&file, "/a", path) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_delete(&file, path) == PLC_STORAGE_ARGUMENT);
    assert(submits == 0 && file.ticket == 0);
    path[PLC_FILE_PATH_SIZE - 1] = 0;
    assert(plc_file_rename(&file, path, "/b") == PLC_STORAGE_BUSY);
    assert(strcmp(submitted.path, path) == 0 && strcmp(submitted.destination, "/b") == 0);
    assert(plc_file_rename(&file, path, "/b") == PLC_STORAGE_OK);
    assert(plc_file_delete(&file, path) == PLC_STORAGE_BUSY);
    assert(submitted.operation == PLC_FILE_REMOVE);
    assert(plc_file_delete(&file, path) == PLC_STORAGE_OK);
}

static void owned_write(void)
{
    plc_file_t file = {0, 0, 7};
    uint8_t bytes[PLC_FILE_BLOCK_SIZE];
    uint32_t count = 999;
    for (unsigned i = 0; i < sizeof(bytes); ++i) bytes[i] = (uint8_t)i;
    assert(plc_file_write(&file, bytes, sizeof(bytes), &count) == PLC_STORAGE_BUSY);
    assert(count == 999 && submitted.length == sizeof(bytes) && submitted.handle == 7);
    memset(bytes, 0, sizeof(bytes));
    for (unsigned i = 0; i < sizeof(bytes); ++i) assert(submitted.data[i] == (uint8_t)i);
    completed.result = sizeof(bytes);
    assert(plc_file_write(&file, bytes, sizeof(bytes), &count) == PLC_STORAGE_OK);
    assert(count == sizeof(bytes) && submits == 1 && polls == 1);
}

static void read_bounds(void)
{
    for (unsigned length = 0; length <= PLC_FILE_BLOCK_SIZE; ++length) {
        reset();
        plc_file_t file = {0, 0, 7};
        uint8_t bytes[PLC_FILE_BLOCK_SIZE + 2];
        memset(bytes, 0xa5, sizeof(bytes));
        uint32_t count = 999;
        assert(plc_file_read(&file, bytes + 1, length, &count) == PLC_STORAGE_BUSY);
        assert(count == 999);
        completed.length = length;
        completed.result = (int32_t)length;
        memset(completed.data, 0x5a, sizeof(completed.data));
        assert(plc_file_read(&file, bytes + 1, length, &count) == PLC_STORAGE_OK);
        assert(count == length && bytes[0] == 0xa5 && bytes[length + 1] == 0xa5);
        for (unsigned i = 0; i < length; ++i) assert(bytes[i + 1] == 0x5a);
    }
}

static void malformed_read(void)
{
    for (unsigned mode = 0; mode < 3; ++mode) {
        reset();
        plc_file_t file = {0, 0, 7};
        char bytes[5] = "safe";
        uint32_t count = 999;
        assert(plc_file_read(&file, bytes, 4, &count) == PLC_STORAGE_BUSY);
        completed.length = mode == 0 ? 5 : 4;
        completed.result = mode == 1 ? 3 : mode == 2 ? -84 : (int32_t)completed.length;
        assert(plc_file_read(&file, bytes, 4, &count) == (mode == 2 ? -84 : PLC_STORAGE_IO));
        assert(strcmp(bytes, "safe") == 0 && count == 999 && file.ticket == 0);
    }
}

static void operation_mismatch(void)
{
    plc_file_t file = {0, 0, 7};
    char bytes[4] = {0};
    uint32_t count = 0;
    assert(plc_file_write(&file, bytes, sizeof(bytes), &count) == PLC_STORAGE_BUSY);
    assert(plc_file_close(&file) == PLC_STORAGE_ARGUMENT);
    assert(plc_file_read(&file, bytes, sizeof(bytes), &count) == PLC_STORAGE_ARGUMENT);
    assert(file.ticket == 42 && polls == 0 && submits == 1);
    completed.result = 4;
    assert(plc_file_write(&file, bytes, sizeof(bytes), &count) == PLC_STORAGE_OK);
    assert(plc_file_close(&file) == PLC_STORAGE_BUSY);
    completed.result = 0;
    assert(plc_file_close(&file) == PLC_STORAGE_OK);
    assert(file.handle == 0 && file.ticket == 0);
}

static void errors(void)
{
    plc_file_t file = {0};
    submit_status = PLC_STORAGE_BUSY;
    assert(plc_file_open(&file, "/a", PLC_OPEN_READ) == PLC_STORAGE_BUSY);
    assert(file.ticket == 0 && file.operation == 0 && polls == 0);
    submit_status = PLC_STORAGE_CAPACITY;
    assert(plc_file_open(&file, "/a", PLC_OPEN_READ) == PLC_STORAGE_CAPACITY);
    assert(file.ticket == 0 && file.handle == 0);
    submit_status = PLC_STORAGE_OK;
    assert(plc_file_open(&file, "/a", PLC_OPEN_READ) == PLC_STORAGE_BUSY);
    poll_status = PLC_STORAGE_STALE;
    assert(plc_file_open(&file, "/a", PLC_OPEN_READ) == PLC_STORAGE_STALE);
    assert(file.ticket == 0 && file.operation == 0 && file.handle == 0);
}

int main(int argc, char **argv)
{
    assert(argc == 2);
    reset();
    if (!strcmp(argv[1], "binding")) binding();
    else if (!strcmp(argv[1], "open_modes")) open_modes();
    else if (!strcmp(argv[1], "input_guards")) input_guards();
    else if (!strcmp(argv[1], "paths")) paths();
    else if (!strcmp(argv[1], "owned_write")) owned_write();
    else if (!strcmp(argv[1], "read_bounds")) read_bounds();
    else if (!strcmp(argv[1], "malformed_read")) malformed_read();
    else if (!strcmp(argv[1], "operation_mismatch")) operation_mismatch();
    else if (!strcmp(argv[1], "errors")) errors();
    else return 2;
    printf("PASS plc_file_contract: %s\n", argv[1]);
    return 0;
}
