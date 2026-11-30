#ifndef REMOTE_WS_H
#define REMOTE_WS_H

#include "common_ws.h" // for sensor_data_t, BUFFER_SIZE
#include "config.h"

#define PIPELINE_BATCH_SIZE 100

typedef struct {
    char name[32];
    double value;
    uint64_t timestamp;
    int warning;
    int valid;
    uint64_t rx_ms;   // backend time (ms) when the last frame for this ID arrived
    uint32_t seq;     // increases by 1 for every received frame of this ID
} latest_sensor_data_t;

typedef struct {
    int id;
    float default_value;
    const char *name;
} sensor_id_map_t;

extern latest_sensor_data_t latest_sensor_state[];
extern sensor_id_map_t sensor_id_map[];
extern size_t SENSOR_ID_MAP_SIZE;
extern double cold_junction_1;

int connect_remote_ws(const char *ip, int port);
void handle_remote_ws_read();
int set_sensor_warning(size_t index, double sensor_value);

// New additions
int initialize_csv_logging();
double apply_sensor_calculations(size_t index, uint16_t sensor_value);

// Board health (new firmware)
void reset_flags_label(uint8_t flags, char *out, size_t out_len);
const char *fault_label(uint8_t code);

#endif // REMOTE_WS_H
