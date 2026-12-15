package dailybrief

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"strings"
	"time"
)

type Mailer struct {
	address, host, sender, username, password string
	insecure                                  bool
}

func NewMailer(address, sender, username, password string, allowInsecure bool) (*Mailer, error) {
	if address == "" && sender == "" && username == "" && password == "" {
		return nil, nil
	}
	host, port, err := net.SplitHostPort(address)
	if err != nil || host == "" || port == "" || !validMailbox(sender) || (username == "") != (password == "") {
		return nil, errors.New("daily brief SMTP requires host:port, a sender email, and an optional username/password pair")
	}
	return &Mailer{address, host, sender, username, password, allowInsecure}, nil
}

func (m *Mailer) Send(ctx context.Context, runID, recipient, subject, markdown string) (string, string) {
	const failed = "邮件投递失败，简报已保存"
	const unknown = "邮件投递结果待核实，未自动重发"
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", m.address)
	if err != nil {
		return "failed", failed
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	deadline, _ := ctx.Deadline()
	if err := conn.SetDeadline(deadline); err != nil {
		return "failed", failed
	}
	client, err := smtp.NewClient(conn, m.host)
	if err != nil {
		return "failed", failed
	}
	defer client.Close()
	if supportsTLS, _ := client.Extension("STARTTLS"); supportsTLS {
		if err := client.StartTLS(&tls.Config{ServerName: m.host, MinVersion: tls.VersionTLS12}); err != nil {
			return "failed", failed
		}
	} else if !m.insecure {
		return "failed", failed
	}
	if m.username != "" {
		if err := client.Auth(smtp.PlainAuth("", m.username, m.password, m.host)); err != nil {
			return "failed", failed
		}
	}
	if err := client.Mail(m.sender); err != nil {
		return "failed", failed
	}
	if err := client.Rcpt(recipient); err != nil {
		return "failed", failed
	}
	body, err := client.Data()
	if err != nil {
		return "failed", failed
	}
	if err := m.writeMessage(body, runID, recipient, subject, markdown); err != nil {
		return "unknown", unknown
	}
	if err := body.Close(); err != nil {
		return "unknown", unknown
	}
	return "sent", ""
}

func (m *Mailer) writeMessage(w io.Writer, runID, recipient, subject, markdown string) error {
	buf := bufio.NewWriter(w)
	from := mail.Address{Address: m.sender}
	to := mail.Address{Address: recipient}
	_, domain, _ := strings.Cut(m.sender, "@")
	_, err := fmt.Fprintf(buf, "From: %s\r\nTo: %s\r\nSubject: %s\r\nDate: %s\r\nMessage-ID: <%s@%s>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n",
		from.String(), to.String(), mime.QEncoding.Encode("utf-8", subject), time.Now().Format(time.RFC1123Z), runID, domain)
	if err != nil {
		return err
	}
	encoder := quotedprintable.NewWriter(buf)
	if _, err := io.WriteString(encoder, markdown); err != nil {
		return err
	}
	if err := encoder.Close(); err != nil {
		return err
	}
	return buf.Flush()
}
