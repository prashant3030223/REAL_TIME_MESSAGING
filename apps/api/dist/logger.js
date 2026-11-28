import pino from "pino";
export function createLogger(config) {
    const isTest = config?.nodeEnv === "test";
    return pino({
        level: isTest ? "silent" : (config?.logLevel || "info"),
    });
}
