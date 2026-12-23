# frozen_string_literal: true

# Fetches the swap on the source chain: its URL and the request.

module ERPC
  module MayanSwiftV2BridgeLocal
    module_function

    def endpoint_url(value)
      source = value == :__bridge_missing__ || value.nil? ? SOLANA_MAYAN_SOURCE_SWAP_ENDPOINT : value
      local_invalid! unless source.is_a?(String) && !source.empty? && source.strip == source
      uri = URI.parse(source)
      hostname = uri.hostname.to_s.downcase
      scheme = uri.scheme.to_s.downcase
      local_invalid! if uri.user || uri.password || uri.query || uri.fragment || uri.host.to_s.empty?
      local_invalid! unless scheme == "https" || (scheme == "http" && %w[localhost 127.0.0.1 ::1].include?(hostname))
      uri.scheme = scheme
      uri.path = uri.path.to_s.sub(%r{/+\z}, "")
      uri.path = "/" if uri.path.empty?
      uri.to_s
    rescue URI::InvalidURIError, ArgumentError
      local_invalid!
    end

    def js_string(value)
      return value ? "true" : "false" if value == true || value == false
      if value.is_a?(Float)
        local_invalid! unless value.finite?
        return value.to_i.to_s if value.to_i == value
        return value.to_s
      end
      value.to_s
    end

    def source_swap_url(endpoint, chain, params)
      uri = URI.parse(endpoint)
      base = uri.path.to_s.sub(%r{/+\z}, "")
      uri.path = "#{base}/get-swap/#{chain}".gsub(%r{/+}, "/")
      query = params.map { |key, value| "#{URI.encode_www_form_component(key.to_s)}=#{URI.encode_www_form_component(js_string(value))}" }.join("&")
      uri.query = query
      uri.fragment = nil
      uri.to_s
    rescue URI::InvalidURIError, ArgumentError
      local_invalid!
    end

    def source_swap_request(client, url, options)
      deadline = local_deadline(client.config.timeout)
      response = nil
      begin
        check_aborted(client, options)
        response = perform_local_adapter_request(
          client, options, deadline,
          method: :get,
          url: url,
          headers: { "accept" => "application/json" },
          body: nil,
          timeout: local_remaining(deadline)
        )
        check_aborted(client, options)
        status = response_status(response)
        fail_local(BridgeErrorCode::PROVIDER_TRANSPORT) unless status.is_a?(Integer)
        fail_local(BridgeErrorCode::PROVIDER_HTTP, status) unless status.between?(200, 299)
        fail_local(BridgeErrorCode::PROVIDER_INVALID_RESPONSE) if response_declared_size(response).to_i > MAX_RESPONSE_BYTES
        body = local_with_deadline(deadline) do
          read_local_response_body(response, client, options, deadline)
        end
        root, raw = local_json_object(body)
        [body, root, raw]
      rescue BridgeError
        dispose_local_response(response)
        raise
      rescue MayanBridgeBodyTooLarge
        dispose_local_response(response)
        fail_local(BridgeErrorCode::PROVIDER_INVALID_RESPONSE)
      rescue TimeoutError, Timeout::Error
        dispose_local_response(response)
        fail_local(BridgeErrorCode::TIMEOUT)
      rescue LocalValidationError, LocalResponseTooLarge, LocalResponseInvalidEncoding
        dispose_local_response(response)
        fail_local(BridgeErrorCode::PROVIDER_INVALID_RESPONSE)
      rescue StandardError
        dispose_local_response(response)
        check_aborted(client, options)
        fail_local(BridgeErrorCode::PROVIDER_TRANSPORT)
      end
    end
  end
end
