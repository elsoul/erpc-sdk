# frozen_string_literal: true

require "openssl"
require "securerandom"
require "socket"
require "timeout"

# A server that keeps its connections open, and numbers them in the order they were accepted.
# The block writes the answer to the socket, or returns it as a text. Without a block the
# answer is the path of the request.
class KeepAliveServer
  Request = Struct.new(:connection, :path, :headers, :body, keyword_init: true)

  # The text of an answer.
  def self.answer(body, status: "200 OK", headers: [])
    ["HTTP/1.1 #{status}", "Content-Length: #{body.bytesize}", *headers].join("\r\n") + "\r\n\r\n#{body}"
  end

  attr_reader :requests, :closed

  def initialize(tls: nil, &answer)
    @server = TCPServer.new("127.0.0.1", 0)
    @tls = tls
    @answer = answer || ->(request, _socket) { KeepAliveServer.answer(request.path) }
    @requests = []
    @closed = Queue.new
    @threads = []
    @accepting = Thread.new do
      (1..).each do |number|
        socket = @server.accept
        @threads << Thread.new { serve(number, socket) }
      end
    end
    (@threads << @accepting).each { |thread| thread.report_on_exception = false }
  end

  def url
    "#{@tls ? "https" : "http"}://127.0.0.1:#{@server.addr[1]}"
  end

  # The connection of each request.
  def connections
    requests.map(&:connection)
  end

  # Waits until a connection has ended, and returns its number.
  def wait_closed
    Timeout.timeout(5) { closed.pop }
  end

  def stop
    @threads.each(&:kill).each(&:join)
    @server.close
  end

  private

  def serve(number, socket)
    socket.setsockopt(Socket::IPPROTO_TCP, Socket::TCP_NODELAY, 1)
    socket = OpenSSL::SSL::SSLSocket.new(socket, @tls).tap { |tls| tls.sync_close = true }.accept if @tls
    while !socket.closed? && (head = socket.gets("\r\n\r\n"))
      headers = head.lines(chomp: true).drop(1).to_h { |line| line.downcase.split(": ", 2).then { |a, b| [a, b] } }
      body = socket.read(headers.fetch("content-length", 0).to_i)
      requests << (request = Request.new(connection: number, path: head.split[1], headers: headers, body: body))
      answer = @answer.call(request, socket)
      socket.write(answer) if answer.is_a?(String)
    end
  rescue IOError, SystemCallError, OpenSSL::SSL::SSLError
    nil
  ensure
    socket.close
    closed << number
  end

  # The settings of a TLS server whose certificate this process trusts from now on.
  def self.tls
    key = OpenSSL::PKey::RSA.new(2048)
    certificate = OpenSSL::X509::Certificate.new
    certificate.version = 2
    certificate.serial = 1
    certificate.subject = certificate.issuer = OpenSSL::X509::Name.parse("/CN=test-#{SecureRandom.hex(8)}")
    certificate.public_key = key.public_key
    certificate.not_before = Time.now - 60
    certificate.not_after = Time.now + 3600
    extensions = OpenSSL::X509::ExtensionFactory.new(certificate, certificate)
    certificate.add_extension(extensions.create_extension("basicConstraints", "CA:TRUE", true))
    certificate.add_extension(extensions.create_extension("subjectAltName", "IP:127.0.0.1"))
    certificate.sign(key, OpenSSL::Digest.new("SHA256"))
    context = OpenSSL::SSL::SSLContext.new
    context.cert = certificate
    context.key = key
    OpenSSL::SSL::SSLContext::DEFAULT_CERT_STORE.add_cert(certificate)
    context
  end
end
