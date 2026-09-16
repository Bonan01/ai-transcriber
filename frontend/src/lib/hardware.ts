export function computeTypeOptions(device: string) {
  const options = [
    { value: "auto", label: "Auto" },
    { value: "float16", label: "FP16 (GPU)" },
    { value: "int8", label: "INT8" },
    { value: "int8_float16", label: "INT8+FP16 (GPU)" },
  ];
  return device === "cpu"
    ? options.filter(option => option.value === "auto" || option.value === "int8")
    : options;
}

export function compatibleComputeType(device: string, computeType: string): string {
  return computeTypeOptions(device).some(option => option.value === computeType) ? computeType : "auto";
}
