package core

// A phone photo is stored sideways and carries an EXIF Orientation tag that says
// how to turn it; browsers honour the tag on the original, so the preview and
// thumbnail made from it must turn the picture the same way.

import (
	"bytes"
	"encoding/binary"
	"image"
)

// jpegOrientation returns the EXIF Orientation (1-8) of a JPEG, or 1 when the
// data is not a JPEG, has no tag or the tag is unreadable.
func jpegOrientation(data []byte) int {
	if len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 {
		return 1
	}
	i := 2
	for i+4 <= len(data) {
		if data[i] != 0xFF {
			return 1
		}
		marker := data[i+1]
		if marker == 0xFF { // fill byte
			i++
			continue
		}
		// Start of scan or end of image: no more headers.
		if marker == 0xDA || marker == 0xD9 {
			return 1
		}
		if marker == 0x01 || marker >= 0xD0 && marker <= 0xD7 { // no length
			i += 2
			continue
		}
		n := int(binary.BigEndian.Uint16(data[i+2:]))
		if n < 2 || i+2+n > len(data) {
			return 1
		}
		if marker == 0xE1 {
			body := data[i+4 : i+2+n]
			if bytes.HasPrefix(body, []byte("Exif\x00\x00")) {
				return tiffOrientation(body[6:])
			}
		}
		i += 2 + n
	}
	return 1
}

func tiffOrientation(t []byte) int {
	if len(t) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(t[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 1
	}
	if order.Uint16(t[2:]) != 42 {
		return 1
	}
	ifd := int(order.Uint32(t[4:]))
	if ifd < 8 || ifd+2 > len(t) {
		return 1
	}
	count := int(order.Uint16(t[ifd:]))
	for k := 0; k < count; k++ {
		e := ifd + 2 + k*12
		if e+12 > len(t) {
			return 1
		}
		if order.Uint16(t[e:]) != 0x0112 {
			continue
		}
		// type SHORT, one value, stored in the first two bytes of the value field
		if order.Uint16(t[e+2:]) != 3 || order.Uint32(t[e+4:]) != 1 {
			return 1
		}
		if v := int(order.Uint16(t[e+8:])); v >= 1 && v <= 8 {
			return v
		}
		return 1
	}
	return 1
}

// orientedSize is the size of an image of w x h after the orientation is applied.
func orientedSize(w, h, orientation int) (int, int) {
	if orientation >= 5 {
		return h, w
	}
	return w, h
}

// orient returns src turned as the EXIF orientation says; orientation 1 (and
// anything unknown) returns src itself.
func orient(src *image.RGBA, orientation int) *image.RGBA {
	if orientation < 2 || orientation > 8 {
		return src
	}
	dw, dh := orientedSize(src.Bounds().Dx(), src.Bounds().Dy(), orientation)
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	orientPix(dst.Pix, dst.Stride, src.Pix[src.PixOffset(src.Rect.Min.X, src.Rect.Min.Y):], src.Stride, src.Bounds().Dx(), src.Bounds().Dy(), orientation)
	return dst
}

// orientNRGBA is orient for a picture that keeps its transparency.
func orientNRGBA(src *image.NRGBA, orientation int) *image.NRGBA {
	if orientation < 2 || orientation > 8 {
		return src
	}
	dw, dh := orientedSize(src.Bounds().Dx(), src.Bounds().Dy(), orientation)
	dst := image.NewNRGBA(image.Rect(0, 0, dw, dh))
	orientPix(dst.Pix, dst.Stride, src.Pix[src.PixOffset(src.Rect.Min.X, src.Rect.Min.Y):], src.Stride, src.Bounds().Dx(), src.Bounds().Dy(), orientation)
	return dst
}

// orientPix copies the sw x sh pixels (4 bytes each) of src into dst, turned.
func orientPix(dst []byte, dstStride int, src []byte, srcStride, sw, sh, orientation int) {
	dw, dh := orientedSize(sw, sh, orientation)
	for y := 0; y < dh; y++ {
		for x := 0; x < dw; x++ {
			var sx, sy int
			switch orientation {
			case 2:
				sx, sy = sw-1-x, y
			case 3:
				sx, sy = sw-1-x, sh-1-y
			case 4:
				sx, sy = x, sh-1-y
			case 5:
				sx, sy = y, x
			case 6:
				sx, sy = y, sh-1-x
			case 7:
				sx, sy = sw-1-y, sh-1-x
			case 8:
				sx, sy = sw-1-y, x
			}
			si, di := sy*srcStride+sx*4, y*dstStride+x*4
			copy(dst[di:di+4], src[si:si+4])
		}
	}
}
