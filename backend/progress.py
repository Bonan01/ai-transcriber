"""Small progress messages only; never put model tensors in the worker queue."""

import math


def stage_progress(queue, status: str, stage: str, message: str, percent=None):
    queue.put({"type": "status", "status": status, "progress_stage": stage,
               "message": message, "progress": percent})


class DiarizationProgress:
    """Report pyannote's measured substeps, without inventing an overall ETA."""

    def __init__(self, queue, device: str):
        self.queue = queue
        self.device = device.upper()
        self.last = None

    def __call__(self, step_name, step_artifact=None, *, completed=None, total=None, **kwargs):
        counted = {"segmentation": "Analyzing speech", "embeddings": "Analyzing voices"}
        percent = None
        if step_name in counted and completed is not None and total is not None:
            stage = counted[step_name]
            if math.isfinite(float(total)) and float(total) > 0 and math.isfinite(float(completed)):
                percent = max(0, min(100, math.floor(float(completed) / float(total) * 100)))
        else:
            # The artifact-only callbacks mark the end of the named step.
            # The following work has no measurable counters.
            stage = {"segmentation": "Counting speakers", "speaker_counting": "Preparing voice analysis",
                     "embeddings": "Grouping speakers", "discrete_diarization": "Finalizing speaker labels"}.get(
                         step_name, "Recognizing speakers")
        update = (stage, percent)
        if update == self.last:
            return
        self.last = update
        stage_progress(self.queue, "diarizing", stage,
                       f"Recognizing speakers · {stage} · {self.device}", percent)
