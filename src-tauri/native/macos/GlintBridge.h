#ifndef GLINT_BRIDGE_H
#define GLINT_BRIDGE_H

#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    uint8_t *data;
    size_t len;
    char *error;
} GlintByteBuffer;

void glint_free_string(char *ptr);
void glint_free_bytes(uint8_t *ptr, size_t len);

char *glint_check_permissions(void);
char *glint_request_permission(const char *permission);
char *glint_open_permission_settings(const char *permission);
void glint_elevate_overlay_window(void *ns_window_ptr);
void glint_play_shutter_sound(void);
void glint_show_user_feedback(
    const char *title,
    const char *message,
    bool is_error,
    const char *permission_to_open,
    const char *reveal_path
);

char *glint_list_displays_json(void);
char *glint_window_mask(uint32_t display_id, uint32_t window_id,
                        double x, double y, double width, double height, bool shadow);
char *glint_list_windows_json(void);
char *glint_capture_display_png(uint32_t display_id, uint8_t **out_data, size_t *out_len);

char *glint_open_longshot(uint32_t display_id, uint32_t x, uint32_t y, uint32_t width, uint32_t height, void **out);
int32_t glint_read_longshot(void *handle, uint8_t *dst, uint32_t width, uint32_t height);
void glint_close_longshot(void *handle);

char *glint_read_pasteboard_json(void);
char *glint_write_clipboard_png(const uint8_t *bytes, size_t len);
char *glint_write_clipboard_text(const char *text);
char *glint_reveal_in_finder(const char *path);
char *glint_open_external_url(const char *url);
char *glint_vision_ocr_png(const uint8_t *bytes, size_t len);
char *glint_generate_test_text_png(const char *text, uint8_t **out_data, size_t *out_len);
char *glint_generate_qr_png(const char *payload, uint8_t **out_data, size_t *out_len);
char *glint_start_screen_record(const char *config_json);
char *glint_stop_screen_record(void);
char *glint_start_audio_record(const char *config_json);
char *glint_stop_audio_record(void);

void glint_menubar_hider_init(void);
bool glint_menubar_hider_toggle(bool hidden);
bool glint_menubar_hider_state(void);
bool glint_menubar_hider_has_visible_item(void);

#ifdef __cplusplus
}
#endif

#endif
