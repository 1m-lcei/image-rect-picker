<div align="center">
  <img src="public/favicon.svg" alt="Image Rect Picker" width="160" height="160">

  <h1>Image Rect Picker</h1>

  <p><strong>Precise image regions. Coordinates in your format.</strong></p>

  <p>Images are never uploaded or saved.</p>
</div>

<hr>

Select a rectangular region in an image and copy its coordinates using your preferred text template. Useful for sprite regions, image-processing commands, and other tasks that need precise pixel coordinates.

## Features

- Open an image or drag and drop it into the workspace.
- Drag to select a region, tap **範囲を作成** (Create selection), or focus the image workspace and press `Enter`.
- Move and resize a selection with a mouse, touch, or pen.
- Use **選択を解除** (Clear selection) to start over at the same zoom.
- Enter coordinates directly, or use arrow keys for 1-pixel adjustments and `Shift` + `arrow` keys for 10 pixels.
- Zoom around the cursor, fit the whole image, or view it at 100%. Coordinates always refer to the original image.
- Pan with `Space` + drag, the middle mouse button, or the Pan mode button. Resize handles stay centered on each visible edge.
- Customize the output template and copy the result.

## Output format

The default template is:

```text
{width}x{height}+{x}+{y}
```

For example, a 30 × 40 selection starting at (10, 20) produces `30x40+10+20`.

| Placeholder           | Value                                                   |
| --------------------- | ------------------------------------------------------- |
| `{x}`, `{y}`          | Top-left coordinates                                    |
| `{width}`, `{height}` | Selection size                                          |
| `{x2}`, `{y2}`        | Exclusive right and bottom edges: x + width, y + height |

Coordinates are whole pixels measured from the top-left corner after the browser applies EXIF orientation. Use the same orientation in your image-processing tool. You can combine placeholders, such as `{x}, {y}, {width}, {height}`.

## Supported images

PNG, JPEG, WebP, GIF, and BMP, up to **256 MiB** and **50 megapixels**. One image and one selection at a time. SVG is not supported.
