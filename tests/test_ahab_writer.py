import base64
import io
import tempfile
import unittest
import uuid
from pathlib import Path

from PIL import Image

import ahab_writer as writer


WORKFLOW = {"nodes": [{"type": kind} for kind in (writer.LOADER, writer.GENERATOR, "PreviewAny",
                                                  "ShortDramaQwenGGUFLoader", "ShortDramaH3Optimize")]}


class AhabWriterTest(unittest.TestCase):
    def test_two_models_share_the_saved_text_pipeline(self):
        with tempfile.TemporaryDirectory() as temp:
            for key, (_, family, model, projector) in writer.VARIANTS.items():
                graph = writer.compile_graph(WORKFLOW, key, "Plan a shot", "A mug", [], temp, str(uuid.uuid4()))
                self.assertEqual(graph["1"]["inputs"]["主模型"], model)
                self.assertEqual(graph["1"]["inputs"]["视觉投影mmproj"], projector)
                self.assertEqual(graph["1"]["inputs"]["模型系列"], family)
                self.assertTrue(graph["2"]["inputs"]["生成后自动卸载"])
                self.assertEqual(graph["3"]["inputs"]["source"], ["2", 0])
                self.assertEqual(list(Path(temp).iterdir()), [])
                converter = writer.compile_conversion(WORKFLOW, key, {"mode": "first", "duration": 3})
                self.assertEqual(converter["1"]["inputs"]["model_name"], model)
                self.assertEqual(converter["2"]["inputs"], {"mode": "first", "duration": 3, "model": ["1", 0]})

    def test_vision_stage_is_private_to_the_job_and_bounded(self):
        stream = io.BytesIO()
        Image.new("RGB", (48, 80)).save(stream, format="JPEG")
        picture = "data:image/jpeg;base64," + base64.b64encode(stream.getvalue()).decode()
        with tempfile.TemporaryDirectory() as temp:
            prompt_id = str(uuid.uuid4())
            graph = writer.compile_graph(WORKFLOW, "large", "Describe", "A mug", [picture], temp, prompt_id)
            reference = f"{writer.STAGING}/{prompt_id}/reference-1.jpg"
            self.assertEqual(graph["4"]["inputs"]["image"], reference + " [temp]")
            self.assertTrue((Path(temp) / reference).is_file())
            writer.cleanup(temp, prompt_id)
            self.assertFalse((Path(temp) / reference).exists())
            with self.assertRaises(ValueError):
                writer.compile_graph(WORKFLOW, "large", "a", "b", ["/tmp/some-file"], temp, prompt_id)
            with self.assertRaises(ValueError):
                writer.submit_inputs({"system": "a", "user": "b", "pictures": [picture] * 10})

    def test_a_modified_canvas_without_the_expected_branch_is_rejected(self):
        with self.assertRaises(ValueError):
            writer.compile_conversion({"nodes": [{"type": "PreviewAny"}]}, "large", {})


if __name__ == "__main__":
    unittest.main()
