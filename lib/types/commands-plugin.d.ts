/**
 * Retired entry point: existing custom presets may still reference /commands.
 * Keeping it inert lets those presets upgrade without editing their YAML.
 * All mode changes now belong to the settings page; no commands are registered.
 */
export declare const name = "blackhole-commands";
export declare function apply(): void;
