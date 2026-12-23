# frozen_string_literal: true

require "json"

require_relative "json_tokens"

module ERPC
  # Checks a whole JSON text before JSON.parse reads it, and keeps the numbers at
  # the wanted paths as they were written. It keeps no other value.
  class JsonPreflight
    # The number at each path that has one.
    attr_reader :numbers
    # Every value and every member name is a token.
    attr_reader :token_count, :max_depth

    # A path is a list of member names. Of equal names in an object the last one
    # counts, as in JSON.parse. A block receives every number and returns what to
    # keep of it.
    def initialize(text, paths, depth_limit: nil, token_limit: nil, number_bytes_limit: nil, &on_number)
      @tokens = JsonTokens.new(text.b)
      @wanted = paths.each_with_object({}) do |path, names|
        path[0...-1].inject(names) { |inner, name| inner[name] ||= {} }[path.last] = path
      end
      @depth_limit = depth_limit
      @token_limit = token_limit
      @number_bytes_limit = number_bytes_limit
      @on_number = on_number
      @numbers = {}
      @token_count = 0
      @max_depth = 0
      # The end mark and the wanted names of each container around the next token.
      @open = []
    end

    def run
      read_value(@wanted)
      until @open.empty?
        end_mark, names = @open.last
        case @tokens.next_kind
        when :comma
          @tokens.pass_mark
          read_value(end_mark == :end_of_object ? read_name(names) : nil)
        when end_mark
          @tokens.pass_mark
          @open.pop
        else
          raise JsonTokens::Invalid
        end
      end
      raise JsonTokens::Invalid if @tokens.next_kind

      self
    end

    private

    # Reads one value. Of a container it reads up to the first value that holds
    # no other, so that a deeply nested text needs no deep call stack.
    def read_value(wanted)
      loop do
        count_token
        case @tokens.next_kind
        when :string
          return @tokens.pass_string
        when :number
          return read_number(wanted)
        when :object
          names = wanted.is_a?(Hash) ? wanted : nil
          return unless open_container(:end_of_object, names)

          wanted = read_name(names)
        when :array
          return unless open_container(:end_of_array, nil)

          wanted = nil
        else
          return @tokens.literal
        end
      end
    end

    # Returns false when the container is empty, and then closes it.
    def open_container(end_mark, names)
      @tokens.pass_mark
      @open << [end_mark, names]
      @max_depth = @open.length if @open.length > @max_depth
      raise JsonTokens::Invalid if @depth_limit && @open.length > @depth_limit
      return true unless @tokens.next_kind == end_mark

      @tokens.pass_mark
      @open.pop
      false
    end

    # Reads the name of a member and its colon. Returns what is wanted there.
    def read_name(names)
      raise JsonTokens::Invalid unless @tokens.next_kind == :string

      count_token
      start = @tokens.position
      escaped = @tokens.pass_string
      # An escape can still be wrong in a way that only JSON.parse knows.
      name = JSON.parse(@tokens.since(start)) if escaped
      name ||= @tokens.since(start)[1...-1] if names
      wanted = names && names[name]
      forget(wanted) if wanted
      raise JsonTokens::Invalid unless @tokens.next_kind == :colon

      @tokens.pass_mark
      wanted
    end

    def forget(wanted)
      wanted.is_a?(Hash) ? wanted.each_value { |inner| forget(inner) } : @numbers.delete(wanted)
    end

    def read_number(wanted)
      raw = @tokens.number(longest: @number_bytes_limit).force_encoding(Encoding::UTF_8)
      kept = @on_number ? @on_number.call(raw) : raw
      @numbers[wanted] = kept if wanted.is_a?(Array)
    end

    def count_token
      @token_count += 1
      raise JsonTokens::Invalid if @token_limit && @token_count > @token_limit
    end
  end

  private_constant :JsonPreflight
end
