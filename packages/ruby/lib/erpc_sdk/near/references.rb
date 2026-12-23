# frozen_string_literal: true

# References to a block, chunk, epoch, transaction or access key, and the check
# of every argument before it is sent.

module ERPC
  module NearFinality
    FINAL = "final".freeze
    OPTIMISTIC = "optimistic".freeze
    VALUES = [FINAL, OPTIMISTIC].freeze
  end

  class NearBlockReference
    attr_reader :kind, :value

    def self.final
      new(:finality, NearFinality::FINAL)
    end

    def self.optimistic
      new(:finality, NearFinality::OPTIMISTIC)
    end

    def self.height(value)
      new(:block_id, validate_height(value))
    end

    def self.from_hash(value)
      raise ConfigError, "NEAR block hash must be a non-empty string", cause: nil unless value.is_a?(String) && !value.empty? && !value.match?(/[\x00-\x1f\x7f]/)
      new(:block_id, value.freeze)
    end

    def self.validate_height(value)
      raise ConfigError, "NEAR block height must be an unsigned integer", cause: nil unless value.is_a?(Integer) && !value.is_a?(TrueClass) && value >= 0 && value <= 18_446_744_073_709_551_615
      value
    end
    private_class_method :validate_height

    def initialize(kind, value)
      @kind = kind.to_sym
      @value = case @kind
               when :finality
                 raise ConfigError, "NEAR finality must be final or optimistic", cause: nil unless [NearFinality::FINAL, NearFinality::OPTIMISTIC].include?(value)
                 value.dup.freeze
               when :block_id
                 if value.is_a?(Integer) && !value.is_a?(TrueClass) && !value.is_a?(FalseClass)
                   self.class.send(:validate_height, value)
                 elsif value.is_a?(String) && !value.empty? && !value.match?(/[\x00-\x1f\x7f]/)
                   value.dup.freeze
                 else
                   raise ConfigError, "NEAR block_id must be an opaque hash or u64 height", cause: nil
                 end
               else
                 raise ConfigError, "NEAR block reference kind is unsupported", cause: nil
               end
      freeze
    end

    def to_h
      { kind == :finality ? "finality" : "block_id" => value }
    end

    def self.selector(reference)
      raise ConfigError, "NEAR block reference is invalid", cause: nil unless reference.instance_of?(self)
      kind = reference.instance_variable_get(:@kind)
      value = reference.instance_variable_get(:@value)
      checked = new(kind, value)
      { checked.kind == :finality ? "finality" : "block_id" => checked.value }
    end
  end

  # How far a transaction must have come before the node answers.
  module NearWaitUntil
    NONE = "NONE"
    INCLUDED = "INCLUDED"
    EXECUTED_OPTIMISTIC = "EXECUTED_OPTIMISTIC"
    INCLUDED_FINAL = "INCLUDED_FINAL"
    EXECUTED = "EXECUTED"
    FINAL = "FINAL"
    VALUES = [NONE, INCLUDED, EXECUTED_OPTIMISTIC, INCLUDED_FINAL, EXECUTED, FINAL].freeze
  end

  # Checks an argument before anything is sent.
  module NearArgument
    module_function

    def text(value)
      raise ConfigError, "NEAR argument must be a non-empty string", cause: nil unless value.is_a?(String) && !value.empty?

      value.dup.freeze
    end

    def u64(value)
      unless value.is_a?(Integer) && value.between?(0, NearTypedValue::U64_MAX)
        raise ConfigError, "NEAR integer must be between 0 and 2^64 - 1", cause: nil
      end

      value
    end

    def block_id(value)
      NearBlockReference.new(:block_id, value).value
    end

    def wait_until(value)
      raise ConfigError, "NEAR wait status is unsupported", cause: nil unless NearWaitUntil::VALUES.include?(value)

      value
    end
  end

  # A reference that must hold exactly the members of one of its class's FORMS,
  # which map each member to its wire name and check.
  class NearReference
    def self.selector(reference)
      params = reference.instance_variable_get(:@params) if reference.instance_of?(self)
      params || raise(ConfigError, "#{name} is required", cause: nil)
    end

    def initialize(**members)
      given = members.compact
      form = self.class::FORMS.find { |candidate| candidate.keys.sort == given.keys.sort }
      raise ConfigError, "#{self.class.name} must name exactly one form", cause: nil unless form

      @params = form.to_h { |member, (wire_name, check)| [wire_name, NearArgument.public_send(check, given[member])] }.freeze
      freeze
    end

    def to_h
      @params
    end
  end

  # A chunk: its hash, or a block and a shard.
  class NearChunkReference < NearReference
    FORMS = [
      { chunk_id: ["chunk_id", :text] },
      { block_id: ["block_id", :block_id], shard_id: ["shard_id", :u64] }
    ].freeze

    def self.from_hash(chunk_id)
      new(chunk_id: chunk_id)
    end

    def self.in_block(block_id, shard_id)
      new(block_id: block_id, shard_id: shard_id)
    end
  end

  # An epoch: its ID, or its last block.
  class NearEpochReference < NearReference
    FORMS = [{ epoch_id: ["epoch_id", :text] }, { block_id: ["block_id", :block_id] }].freeze

    def self.from_id(epoch_id)
      new(epoch_id: epoch_id)
    end

    def self.at_block(block_id)
      new(block_id: block_id)
    end
  end

  # A transaction: its hash and sender, or the signed transaction in Base64.
  class NearTransactionReference < NearReference
    FORMS = [
      { hash: ["tx_hash", :text], sender_account_id: ["sender_account_id", :text] },
      { signed_tx_base64: ["signed_tx_base64", :text] }
    ].freeze

    def self.from_hash(hash, sender_account_id)
      new(hash: hash, sender_account_id: sender_account_id)
    end

    def self.signed(signed_tx_base64)
      new(signed_tx_base64: signed_tx_base64)
    end
  end

  class NearAccessKeyReference < NearReference
    FORMS = [{ account_id: ["account_id", :text], public_key: ["public_key", :text] }].freeze

    def initialize(account_id:, public_key:)
      super
    end
  end
end
