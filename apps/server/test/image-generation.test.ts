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

it("posts single or ordered multiple reference images without JSON headers or text fallback", async () => {
  const provider = { baseUrl: "https://provider.test/v1", apiKey: "fixture" };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [{ b64_json: "iVBORabc" }] }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", request);
  const refs = ["first", "second"].map((x) => new Blob([x], { type: "image/png" }));
  await generateProviderImage(provider, "model", "change", undefined, refs.slice(0, 1));
  expect(request.mock.calls[0]![0]).toBe("https://provider.test/v1/images/edits");
  const { headers, body } = request.mock.calls[0]![1];
  expect(headers).toEqual({ authorization: "Bearer fixture" });
  expect(await body.get("image").text()).toBe("first");
  expect(body.get("prompt")).toBe("change");
  await expect(
    generateProviderImage(provider, "model", "combine", undefined, refs),
  ).rejects.toThrow(/404/);
  expect(
    await Promise.all(
      request.mock.calls[1]![1].body.getAll("image[]").map((file: File) => file.text()),
    ),
  ).toEqual(["first", "second"]);
  expect(request).toHaveBeenCalledTimes(2);
});
it("passes the original and ordered references through Seedream's image field", async () => {
  const request = vi
    .fn()
    .mockImplementation(() => Response.json({ data: [{ b64_json: "iVBORabc" }] }));
  vi.stubGlobal("fetch", request);
  const refs = ["a", "b"].map((x) => new Blob([x], { type: "image/png" }));
  for (const n of [1, 2]) {
    await generateProviderImage(
      { baseUrl: "https://example.test/api/v3" },
      "doubao-seedream-5-5-261028",
      "edit",
      undefined,
      refs.slice(0, n),
    );
    const [url, init] = request.mock.calls[n - 1]!;
    expect(url).toBe("https://example.test/api/v3/images/generations");
    expect(JSON.parse(init.body).image).toEqual(
      n === 1
        ? "data:image/png;base64,YQ=="
        : ["data:image/png;base64,YQ==", "data:image/png;base64,Yg=="],
    );
  }
});
