"""Resolve supported inference settings inside the worker process."""

CPU_INCOMPATIBLE_TYPES = {"float16", "int8_float16"}


def validate_cpu_compute_type(device: str, compute_type: str) -> None:
    if device == "cpu" and compute_type in CPU_INCOMPATIBLE_TYPES:
        raise ValueError("FP16 modes are not supported on CPU. Set Compute Type to Auto or INT8.")


def resolve_hardware(device: str, compute_type: str) -> tuple[str, str]:
    import ctranslate2

    supported = set()
    if device == "auto":
        try:
            supported = ctranslate2.get_supported_compute_types("cuda")
        except RuntimeError:
            pass
        device = "cuda" if supported else "cpu"
    if not supported:
        supported = ctranslate2.get_supported_compute_types(device)
    validate_cpu_compute_type(device, compute_type)
    if compute_type == "auto":
        preferences = ("float16", "int8_float16", "int8", "float32") if device == "cuda" else ("int8", "int8_float32", "float32")
        compute_type = next((value for value in preferences if value in supported), "auto")
    if compute_type not in supported:
        raise ValueError(f"Compute Type '{compute_type}' is unavailable on {device.upper()}. Set Compute Type to Auto or select another device.")
    return device, compute_type


def explain_hardware_error(error: Exception, device: str) -> str:
    message = str(error)
    lower = message.lower()
    if any(term in lower for term in ("out of memory", "cublas_status_alloc_failed", "cudnn_status_alloc_failed")):
        if device == "cuda" or any(term in lower for term in ("cuda", "cublas", "cudnn")):
            return "Not enough GPU memory. Choose a smaller model, close other GPU-heavy applications, or switch Hardware Device to CPU."
        return "Not enough system memory. Choose a smaller model or close other applications."
    if isinstance(error, MemoryError) or any(term in lower for term in ("bad_alloc", "cannot allocate memory", "unable to allocate")):
        return "Not enough system memory. Choose a smaller model or close other applications."
    if any(term in lower for term in ("cublas", "cudnn", "cuda driver", "cuda runtime", "cuda is not", "cuda support")):
        return "CUDA runtime is unavailable. Use a CUDA-enabled build with a compatible NVIDIA driver, or switch Hardware Device to CPU."
    return message
