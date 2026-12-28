idf_component_register(
    SRCS
        "src/nexora_widget_registry.c"
        "src/nexora_asset_cache.c"
        "src/nexora_debug_agent.c"
    INCLUDE_DIRS "include"
    REQUIRES driver lvgl
)
