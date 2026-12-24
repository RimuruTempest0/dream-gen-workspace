package core

// Why a request of the 协作助手 or of speech got no answer, without the address:
// Go's network errors carry the service's full URL, its host name and the
// address dialled. None of that may be shown to the person or written into the
// monitor, whose table can be exported, so the error is named in fixed words.

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/url"
	"strings"
	"syscall"
)

type netFailure struct {
	// record is what the monitor row says; dropReason reads these words.
	record string
	// text is the catalog key of the reason the person reads.
	text string
}

var (
	netTimeout = netFailure{"connection timeout", "assist.net.timeout"}
	netRefused = netFailure{"connection refused", "assist.net.refused"}
	netName    = netFailure{"host name not found", "assist.net.name"}
	netReset   = netFailure{"connection reset", "assist.net.reset"}
	netClosed  = netFailure{"connection closed early (EOF)", "assist.net.closed"}
	netSecure  = netFailure{"TLS connection failed", "assist.net.tls"}
	netProxy   = netFailure{"system proxy failed", "assist.net.proxy"}
	netStopped = netFailure{"canceled", "assist.net.other"}
	netOther   = netFailure{"connection failed", "assist.net.other"}
)

// The Windows socket errors, which syscall does not all name.
const (
	wsaConnectionAborted = syscall.Errno(10053)
	wsaConnectionReset   = syscall.Errno(10054)
	wsaTimedOut          = syscall.Errno(10060)
	wsaRefused           = syscall.Errno(10061)
)

// netFailureOf names what went wrong with a connection.
func netFailureOf(e error) netFailure {
	// The outer error of the HTTP client is the one with the URL in its words.
	var u *url.Error
	if errors.As(e, &u) {
		if u.Op == "proxy" {
			return netProxy
		}
		e = u.Err
	}
	var op *net.OpError
	if errors.As(e, &op) && (op.Op == "proxyconnect" || strings.HasPrefix(op.Op, "socks")) {
		return netProxy
	}
	var timeout net.Error
	var name *net.DNSError
	var errno syscall.Errno
	switch {
	case errors.Is(e, context.Canceled) || errors.Is(e, errAssistStopped):
		return netStopped
	case errors.Is(e, context.DeadlineExceeded) || errors.As(e, &timeout) && timeout.Timeout():
		return netTimeout
	case errors.As(e, &name):
		return netName
	case errors.As(e, &errno):
		switch errno {
		case syscall.ECONNREFUSED, wsaRefused:
			return netRefused
		case syscall.ECONNRESET, syscall.ECONNABORTED, syscall.EPIPE, wsaConnectionReset, wsaConnectionAborted:
			return netReset
		case syscall.ETIMEDOUT, wsaTimedOut:
			return netTimeout
		}
		return netOther
	case errors.Is(e, io.EOF) || errors.Is(e, io.ErrUnexpectedEOF):
		return netClosed
	}
	var record tls.RecordHeaderError
	var certificate *tls.CertificateVerificationError
	if errors.As(e, &record) || errors.As(e, &certificate) {
		return netSecure
	}
	// What the libraries say without a type of its own.
	said := strings.ToLower(e.Error())
	switch {
	case strings.Contains(said, "tls:") || strings.Contains(said, "x509:") || strings.Contains(said, "https client"):
		return netSecure
	case strings.Contains(said, "server closed"):
		return netClosed
	}
	return netOther
}

// netRecord is netFailureOf for the monitor row of a request to c. A connection
// to a proxy on this computer that broke is marked, as dropReason tells it apart.
func netRecord(c Connection, e error) string {
	record := netFailureOf(e).record
	if localPeer.MatchString(e.Error()) && !loopbackService(c) {
		return "local proxy: " + record
	}
	return record
}

// loopbackService reports a service that itself runs on this computer.
func loopbackService(c Connection) bool {
	u, e := url.Parse(c.BaseURL)
	if e != nil {
		return false
	}
	ip := net.ParseIP(u.Hostname())
	return u.Hostname() == "localhost" || ip != nil && ip.IsLoopback()
}
