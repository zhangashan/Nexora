idf_component_register(
    SRCS "nexora_touch.c" "nexora_button.c"
    INCLUDE_DIRS "include"
    REQUIRES driver esp_timer freertos
)
