import copy
import os
import unittest
from unittest.mock import patch

import ahab_render
import project


class AhabRenderTest(unittest.TestCase):
    def setUp(self):
        mode = patch.dict(os.environ, {"AHAB_EDITOR_NATIVE_WORKFLOWS": "1"})
        mode.start()
        self.addCleanup(mode.stop)
        self.project = project.new_project("QA")
        self.project["profile"] = ahab_render.H3
        self.clip, _ = project.add_clip(
            self.project, {"action": "A woman looks at the camera.", "seconds": 5}, place=False,
        )
        self.first = {"file": "start.png", "subfolder": "h3take_projects/QA/assets"}
        self.last = {"file": "end.png", "subfolder": "h3take_projects/QA/assets"}

    def test_new_managed_projects_use_two_pass(self):
        self.assertEqual(project.project_profile(project.new_project("New"))[0], ahab_render.H3)
        self.assertEqual(project.project_profile(self.project)[0], ahab_render.H3)

    def test_h3_routes_people_and_anchors_separately_and_records_export(self):
        cast = project.add_cast(self.project, {
            "name": "Ava", "description": "the woman by the window", "file": "avatar.png",
            "voice": {"file": "voice.wav", "subfolder": "h3take_projects/QA/assets"},
        })
        self.clip.update(first=self.first, last=self.last, cast=[cast["id"]],
                         speaker="@Ava", dialogue="你好。", language="Chinese")
        job, graph = project.plan_render(self.project, "QA", self.clip["id"], "draft", 42)
        ref = graph["20"]["inputs"]
        self.assertIn("in <Picture 1>.", ref["prompt"])
        self.assertIn("[Chinese] 你好。", ref["prompt"])
        self.assertEqual(ref["ref_images.ref_image_0"], ["ahab-reference-0", 0])
        self.assertEqual(ref["ref_audios.ref_audio_0"], ["ahab-voice", 0])
        self.assertEqual((ref["width"], ref["height"], ref["length"]), (640, 352, 124))
        self.assertEqual(graph["ahab-first-image"]["inputs"]["image"],
                         "h3take_projects/QA/assets/start.png [output]")
        self.assertEqual(graph["ahab-last-guide"]["inputs"]["frame_idx"], -1)
        self.assertEqual(graph["ahab-last-guide"]["inputs"]["positive"], ["ahab-first-guide", 0])
        self.assertEqual(graph["26"]["class_type"], "SelfLiftH3Sampler")
        self.assertEqual(graph["26"]["inputs"]["positive"], ["ahab-last-guide", 0])
        self.assertEqual(graph["26"]["inputs"]["transition_step"], 6)
        self.assertEqual(graph["26"]["inputs"]["lowres_scale"], 0.6)
        self.assertEqual(graph["26"]["inputs"]["seed"], 42)
        self.assertEqual(graph["29"]["inputs"]["audio"], ["28", 0])
        self.assertEqual(job["output_node"], "30")
        self.assertEqual(job["models"]["steps"], 10)
        self.assertEqual(graph["30"]["inputs"]["filename_prefix"],
                         f"h3take_projects/QA/clips/{self.clip['id']}_{job['take']}")
        self.assertEqual(graph["30"]["inputs"]["format.codec.encoding.crf"], 16)

    def test_shared_queue_voice_validates_the_staged_audio_nodes(self):
        cast = project.add_cast(self.project, {
            "name": "Ava", "file": "avatar.png",
            "voice": {"file": "voice.wav", "subfolder": "h3take_projects/QA/assets"},
        })
        self.clip.update(cast=[cast["id"]], speaker="@Ava", dialogue="你好。", language="Chinese")
        template = ahab_render.template(ahab_render.H3)
        available = {file for _, _, file in ahab_render._model_dependencies(template)}
        available.update("node:" + node["class_type"] for node in template.values())
        available.update({"node:ShortDramaReadImage", "node:LoadAudio", "node:TrimAudioDuration"})
        with patch.dict(os.environ, {"AHAB_EDITOR_SHARED_QUEUE": "1"}):
            _, graph = project.plan_render(self.project, "QA", self.clip["id"], "draft", 42, available)
            self.assertEqual(graph["ahab-voice"]["class_type"], "H3LoadSound")
            for missing in ("LoadAudio", "TrimAudioDuration"):
                with self.subTest(missing=missing):
                    with self.assertRaisesRegex(ValueError, "node:" + missing):
                        project.plan_render(self.project, "QA", self.clip["id"], "draft", 42,
                                            available - {"node:" + missing})
        with patch.dict(os.environ, {"AHAB_EDITOR_SHARED_QUEUE": "0"}):
            with self.assertRaisesRegex(ValueError, "node:H3LoadSound"):
                project.plan_render(self.project, "QA", self.clip["id"], "draft", 42, available)
            project.plan_render(self.project, "QA", self.clip["id"], "draft", 42,
                                available | {"node:H3LoadSound"})

    def test_saved_pi_settings_now_render_through_two_pass_and_keep_old_takes(self):
        self.project.update(profile="pi_h3", format="9:16", sizes={"final": "768x1344"})
        self.clip.update(first=self.first, last=self.last, profile="ahab_pi", seconds=15)
        history = [{"id": "t-old", "quality": "draft", "models": {"profile": "ahab_pi", "profile_title": "极速 pi-H3 1.5"}}]
        self.clip["takes"] = copy.deepcopy(history)
        for quality in ("draft", "final"):
            job, graph = project.plan_render(self.project, "QA", self.clip["id"], quality, 42)
            reference = graph["20"]["inputs"]
            self.assertEqual(reference["length"], 362)
            self.assertEqual(graph["26"]["class_type"], "SelfLiftH3Sampler")
            self.assertEqual(graph["26"]["inputs"]["seed"], 42)
            self.assertEqual(graph["26"]["inputs"]["positive"], ["ahab-last-guide", 0])
            self.assertEqual(job["output_node"], "30")
            self.assertEqual(job["models"]["profile"], ahab_render.H3)
            self.assertEqual(job["models"]["steps"], 10)
            self.assertNotIn("48", graph)
        self.assertEqual(self.clip["takes"], history)
        self.assertEqual(job["size"], [768, 1344])

    def test_many_cast_pictures_fit_the_two_pass_reference_slots(self):
        member = project.add_cast(self.project, {
            "name": "Ava", "file": "portrait.png",
            "pictures": [{"file": f"view-{i}.png"} for i in range(7)],
        })
        other = project.add_cast(self.project, {"name": "Bea", "file": "bea.png"})
        self.clip["cast"] = [member["id"], other["id"]]
        _, graph = project.plan_render(self.project, "QA", self.clip["id"], "draft", 42)
        slots = [value for key, value in graph["20"]["inputs"].items() if key.startswith("ref_images.ref_image_")]
        self.assertEqual(len(slots), ahab_render.MAX_REFERENCE_IMAGES)
        self.assertIn("bea.png [output]", [graph[node]["inputs"]["image"] for node, _ in slots])

    def test_native_prompt_preserves_h3_optimizer_preamble_and_original_text(self):
        sections = (
            "integrated_multimodal_description: [Shot 1] A woman looks at the camera.\r\n"
            "\r\noverall_soundscape:\r\nQuiet wind.\r\n\r\nnon_diegetic_music: N/A\r\n"
        )
        for preamble in (
            "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.",
            "How the reference pictures align with the target video — Picture 1 opens the shot. Picture 2 closes it.",
        ):
            with self.subTest(preamble=preamble):
                prompt = "  " + preamble + "\r\n\r\n" + sections
                for saved_profile in (ahab_render.H3, "ahab_pi"):
                    self.clip.update(action=prompt, profile=saved_profile, first=self.first)
                    _, graph = project.plan_render(self.project, "QA", self.clip["id"], "draft", 42)
                    self.assertEqual(graph["20"]["inputs"]["prompt"], prompt)

    def test_native_prompt_keeps_direct_headers_and_requires_complete_prefaced_sections(self):
        legacy = "  subject_definitions: A woman.\n"
        self.assertTrue(project.is_h3_prompt(legacy))
        self.assertFalse(project.is_h3_prompt(
            "Before the shot.\nintegrated_multimodal_description: A woman.\noverall_soundscape:\nnon_diegetic_music: N/A"
        ))
        self.assertFalse(project.is_h3_prompt(
            "Before the shot.\nintegrated_multimodal_description: A woman.\nnon_diegetic_music: N/A"
            "\noverall_soundscape: Wind."
        ))

    def test_managed_profiles_keep_legacy_take_data_and_list_required_dependencies(self):
        self.project["profile"] = "hyperflow"
        self.assertEqual(project.describe(self.project)["profile"], ahab_render.H3)
        self.assertEqual(self.project["profile"], "hyperflow")
        rows = project.profile_status(None)
        self.assertEqual([row["id"] for row in rows], [ahab_render.H3])
        deps = {file for _, _, file in ahab_render._model_dependencies(ahab_render.template(ahab_render.H3))}
        nodes = {node["class_type"] for node in ahab_render.template(ahab_render.H3).values()}
        available = deps | {"node:" + name for name in nodes | {"ShortDramaReadImage"}}
        rows = project.profile_status(available)
        self.assertTrue(rows[0]["available"])
        rows = project.profile_status(available - {"node:SelfLiftH3Sampler"})
        self.assertEqual(rows[0]["missing"], ["node:SelfLiftH3Sampler"])

    def test_rejects_unsupported_inputs_and_escaping_image_paths(self):
        self.clip.update(cast=[], first={"file": "other.png", "subfolder": ".."})
        with self.assertRaisesRegex(ValueError, "素材路径"):
            project.plan_render(self.project, "QA", self.clip["id"], "draft")
        self.clip.update(first=None, motion={"mode": "choreography"})
        with self.assertRaisesRegex(ValueError, "运动替换"):
            project.plan_render(self.project, "QA", self.clip["id"], "draft")


if __name__ == "__main__":
    unittest.main()
