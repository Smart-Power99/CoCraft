import { afterEach, expect, it, vi } from "vitest";
import { generateProviderImage } from "../src/image-generation.ts";

afterEach(() => vi.unstubAllGlobals());

it("submits and checks the ModelScope image task using its documented headers", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ task_id: "task-1" }))
    .mockResolvedValueOnce(
      Response.json({
        task_status: "SUCCEED",
        output_images: ["https://cdn.example.test/out.png"],
      }),
    );
  vi.stubGlobal("fetch", request);

  const result = await generateProviderImage(
    { baseUrl: "https://api-inference.modelscope.cn/v1", apiKey: "fixture" },
    "org/image",
    "a white square",
  );

  expect(result.src).toBe("https://cdn.example.test/out.png");
  expect(request).toHaveBeenNthCalledWith(
    1,
    "https://api-inference.modelscope.cn/v1/images/generations",
    expect.objectContaining({
      headers: expect.objectContaining({ "X-ModelScope-Async-Mode": "true" }),
    }),
  );
  expect(request).toHaveBeenNthCalledWith(
    2,
    "https://api-inference.modelscope.cn/v1/tasks/task-1",
    expect.objectContaining({
      headers: expect.objectContaining({ "X-ModelScope-Task-Type": "image_generation" }),
    }),
  );
});
