# frozen_string_literal: true

require "json"
require "openssl"
require "socket"
require "timeout"

module ERPC
  # What an error says about a request that failed.
  module Failure
    BODY_LIMIT = 65_536
    BODY_WAIT = 1
    REASON_LIMIT = 300
    CLOSED = [EOFError, Errno::ECONNRESET, Errno::EPIPE].freeze
    CLOSED_IN_TLS = ->(error) { error.is_a?(OpenSSL::SSL::SSLError) && error.message.include?("unexpected eof") }

    module_function

    def answer(response, redactions)
      headers = response.headers if response.respond_to?(:headers)
      http(response.status, response.body, headers, redactions)
    end

    # Describes an answer whose status is not a success. `body` is a text or its chunks.
    # The status is known, so the text that explains it is read only for a moment.
    # The moment ends before the request times out, so that the status is kept.
    def http(status, body, headers, redactions, time_left: Float::INFINITY)
      text = read(body, [BODY_WAIT, time_left / 2.0].min)
      reason = Redaction.text(reason_in(text), redactions)
      reason = reason.sub(/\A\u26A0\uFE0F?/, "").gsub(/(?:[[:space:]]|[[:cntrl:]])+/, " ").strip[0, REASON_LIMIT]
      _, retry_after = headers.to_h.find { |name, _| name.to_s.casecmp?("retry-after") }
      retry_after = Array(retry_after).first.to_s
      HttpError.new(
        status,
        reason: reason.empty? ? nil : reason,
        retry_after: retry_after.match?(/\A[0-9]{1,9}\z/) ? retry_after.to_i : nil
      )
    end

    # Keeps only the reason. The text of the library's error may quote the
    # request or the answer.
    def transport(error, message = "Unable to reach ERPC")
      reason, text =
        case error
        when SocketError then ["dns", "the host name was not found"]
        when Errno::ECONNREFUSED then ["refused", "the connection was refused"]
        when Errno::ENETUNREACH, Errno::EHOSTUNREACH then ["unreachable", "the network is unreachable"]
        when *CLOSED, CLOSED_IN_TLS then ["closed", "the connection was closed before the answer was complete"]
        when OpenSSL::SSL::SSLError then ["tls", "the TLS connection failed"]
        end
      TransportError.new([message, text].compact.join(": "), reason: reason)
    end

    def read(body, wait)
      return body if body.is_a?(String)

      text = +"".b
      Timeout.timeout([wait, 0.001].max) do
        body.each do |chunk|
          text << chunk.to_s.b
          return "" if text.bytesize > BODY_LIMIT
        end
      end
      text
    rescue StandardError
      ""
    end

    # Reads `{message}`, `{error: text}`, and `{error: {message}}`.
    def reason_in(body)
      return "" if body.bytesize > BODY_LIMIT

      answer = JSON.parse(body)
      return "" unless answer.is_a?(Hash)

      error = answer["error"]
      nested = error.is_a?(Hash) ? error["message"] : error
      [nested, answer["message"]].find { |value| value.is_a?(String) }.to_s
    rescue JSON::JSONError, EncodingError
      ""
    end

    private_class_method :read, :reason_in
  end
  private_constant :Failure
end
